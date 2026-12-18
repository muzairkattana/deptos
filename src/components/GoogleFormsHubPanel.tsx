import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardList,
  CloudUpload,
  Database,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  Globe,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord, RecordStatus } from '../types';
import {
  buildSafeGoogleFormEmbedUrl,
  parseCsvToTitledResponses,
  type ScrapedGoogleFormSchema,
  validateGoogleFormUrl,
  validateGoogleSheetUrl,
} from '../utils/googleFormScraper';
import { mapTitledResponsesToRecords, type TitledExternalResponse } from '../utils/formSync';
import { resilientFetch } from '../utils/networkResilience';
import {
  fetchGoogleFormStructureViaApi,
  fetchGoogleSheetResponsesViaApi,
  fetchLiveGoogleFormResponses,
  getWorkspaceAccessToken,
  listMyGoogleDriveFiles,
  updateLiveGoogleFormInfo,
  type GoogleDriveFileItem,
} from '../services/workspaceAuth';
import { ConfirmDialog } from './ConfirmDialog';
import { ParticipantFieldValue } from './ParticipantFieldValue';
import { buildPortalAuthHeaders } from '../utils/clientAuthHeaders';

interface GoogleFormsHubPanelProps {
  activeForm: DeptForm;
  formRecords: FormRecord[];
  settings: DeptSettings;
  readOnly?: boolean;
  isSyncingWorkspace: boolean;
  isPullingResponses: boolean;
  onRequestPublishSync: () => void;
  onPullResponses?: (
    formId?: string,
    opts?: { includeGoogle?: boolean; interactive?: boolean }
  ) => Promise<{ addedCount: number; mergedRecords: FormRecord[] }>;
  onAddForm: (form: DeptForm) => void;
  onUpdateForm: (form: DeptForm) => void;
  onMergeRecords: (incoming: FormRecord[]) => number;
  onUpdateRecord: (record: FormRecord) => void;
  onDeleteRecords?: (recordIds: string[]) => void;
  onOpenRecordDetail: (recordId: string) => void;
  onOpenRecordCert: (recordId: string) => void;
  onOpenFullRecords: (formId: string) => void;
  onRequestGoogleSignIn: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const GoogleFormsHubPanel: React.FC<GoogleFormsHubPanelProps> = ({
  activeForm,
  formRecords,
  settings,
  readOnly = false,
  isSyncingWorkspace,
  isPullingResponses,
  onRequestPublishSync,
  onPullResponses,
  onAddForm,
  onUpdateForm,
  onMergeRecords,
  onUpdateRecord,
  onDeleteRecords,
  onOpenRecordDetail,
  onOpenRecordCert,
  onOpenFullRecords,
  onRequestGoogleSignIn,
  onToast,
}) => {
  const [formUrlInput, setFormUrlInput] = useState(activeForm.googleFormUrl || '');
  const [sheetUrlInput, setSheetUrlInput] = useState(activeForm.googleSheetUrl || '');
  const [isScrapingForm, setIsScrapingForm] = useState(false);
  const [isScrapingResponses, setIsScrapingResponses] = useState(false);
  const [showLiveEmbed, setShowLiveEmbed] = useState(false);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);

  // CSV paste / upload importer
  const [showCsvImporter, setShowCsvImporter] = useState(false);
  const [csvText, setCsvText] = useState('');
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  // Managed responses table state
  const [respSearch, setRespSearch] = useState('');
  const [respStatus, setRespStatus] = useState<'All' | RecordStatus>('All');
  const [editingRecord, setEditingRecord] = useState<FormRecord | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [editStatus, setEditStatus] = useState<RecordStatus>('Verified');
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [confirmPushMetaOpen, setConfirmPushMetaOpen] = useState(false);
  const [isPushingMeta, setIsPushingMeta] = useState(false);

  // Browse My Google Forms (from connected Gmail / Google Drive)
  const [showMyFormsDrawer, setShowMyFormsDrawer] = useState(false);
  const [myGoogleForms, setMyGoogleForms] = useState<GoogleDriveFileItem[]>([]);
  const [loadingMyForms, setLoadingMyForms] = useState(false);
  const [importingFormId, setImportingFormId] = useState<string | null>(null);

  useEffect(() => {
    setFormUrlInput(activeForm.googleFormUrl || '');
    setSheetUrlInput(activeForm.googleSheetUrl || '');
    setShowLiveEmbed(false);
  }, [activeForm.id, activeForm.googleFormUrl, activeForm.googleSheetUrl]);

  const embedUrl = useMemo(
    () => buildSafeGoogleFormEmbedUrl(activeForm.googleFormUrl),
    [activeForm.googleFormUrl]
  );

  const filteredResponses = useMemo(() => {
    const q = respSearch.trim().toLowerCase();
    return formRecords.filter((rec) => {
      if (respStatus !== 'All' && rec.status !== respStatus) return false;
      if (!q) return true;
      const joined = `${Object.values(rec.data).join(' ')} ${rec.status} ${rec.id}`.toLowerCase();
      return joined.includes(q);
    });
  }, [formRecords, respSearch, respStatus]);

  // Helper: scrape responses from linked Google Sheet (API if signed in, else public CSV scraper)
  const scrapeLinkedSheetResponses = async (overrideSheetUrl?: string, silent = false) => {
    const candidateUrl = (overrideSheetUrl ?? sheetUrlInput ?? activeForm.googleSheetUrl ?? '').trim();
    const validated = validateGoogleSheetUrl(candidateUrl);
    if (!validated.ok || !validated.spreadsheetId) {
      if (!silent) {
        onToast(validated.error || 'Paste a valid Google Sheets URL first.', 'warning');
      }
      return 0;
    }

    setIsScrapingResponses(true);
    try {
      // Save link onto activeForm if changed
      if (
        activeForm.googleSheetId !== validated.spreadsheetId ||
        activeForm.googleSheetUrl !== validated.normalizedUrl
      ) {
        onUpdateForm({
          ...activeForm,
          googleSheetId: validated.spreadsheetId,
          googleSheetUrl: validated.normalizedUrl,
        });
      }

      const token = getWorkspaceAccessToken();
      if (token) {
        try {
          const pulled = await fetchGoogleSheetResponsesViaApi(
            activeForm,
            validated.spreadsheetId,
            token,
            formRecords,
            settings.refPrefix
          );
          const added = onMergeRecords(pulled.imported);
          if (!silent) {
            onToast(
              added > 0
                ? `Synced ${added} new response(s) from Google Sheet (${pulled.totalRemote} total rows).`
                : `Checked Google Sheet (${pulled.totalRemote} rows) — all responses are already up to date.`,
              added > 0 ? 'success' : 'info'
            );
          }
          return added;
        } catch {
          // Fall through to server-side public CSV scraper
        }
      }

      const res = await resilientFetch(
        '/api/google-forms/scrape-responses',
        {
          method: 'POST',
          headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ sheetUrl: candidateUrl }),
        },
        { timeoutMs: 15_000, retryUnsafe: true, retries: 1 }
      );
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        responses?: TitledExternalResponse[];
        error?: string;
      };
      if (!res.ok || !json.ok || !Array.isArray(json.responses)) {
        throw new Error(json.error || 'Unable to scrape Google Sheet responses.');
      }

      const mapped = mapTitledResponsesToRecords(
        activeForm,
        json.responses,
        formRecords,
        settings.refPrefix
      );
      const added = onMergeRecords(mapped);
      if (!silent) {
        onToast(
          added > 0
            ? `Scraped ${added} new Google Form response(s) into UETMEvents!`
            : `Scraped ${json.responses.length} row(s) — all responses are already synced.`,
          added > 0 ? 'success' : 'info'
        );
      }
      return added;
    } catch (err) {
      if (!silent) {
        onToast(
          err instanceof Error ? err.message : 'Unable to scrape Google Sheet responses.',
          'warning'
        );
      }
      return 0;
    } finally {
      setIsScrapingResponses(false);
    }
  };

  // Unified Pull + Scrape button (Google Forms API + Public Form Submissions + Linked Google Sheet Scraper)
  const handlePullAndScrapeAll = async (silent = false) => {
    let addedTotal = 0;
    if (onPullResponses) {
      const pulled = await onPullResponses(activeForm.id, {
        includeGoogle: true,
        interactive: !silent && !sheetUrlInput.trim(),
      });
      addedTotal += pulled.addedCount;
    }
    if (sheetUrlInput.trim() || activeForm.googleSheetUrl) {
      addedTotal += await scrapeLinkedSheetResponses(undefined, silent);
    }
    if (!silent && addedTotal === 0 && !onPullResponses && !sheetUrlInput.trim()) {
      onToast('Link a Google Form or Google Sheet URL first to scrape responses.', 'info');
    }
  };

  // Optional 30s live auto-sync polling (pauses automatically when offline or tab is hidden)
  useEffect(() => {
    if (!autoSyncEnabled) return;
    const timer = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      handlePullAndScrapeAll(true).catch(() => {});
    }, 30000);
    return () => window.clearInterval(timer);
  }, [autoSyncEnabled, activeForm.id, sheetUrlInput]);

  // Scrape Google Form public page -> create new managed form OR link to current form
  const handleScrapeGoogleForm = async (mode: 'import-new' | 'link-current') => {
    const raw = formUrlInput.trim();
    const validated = validateGoogleFormUrl(raw);
    if (!validated.ok) {
      onToast(validated.error || 'Enter a valid Google Form URL.', 'warning');
      return;
    }

    setIsScrapingForm(true);
    try {
      const res = await resilientFetch(
        '/api/google-forms/scrape',
        {
          method: 'POST',
          headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ url: raw }),
        },
        { timeoutMs: 15_000, retryUnsafe: true, retries: 1 }
      );
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        schema?: ScrapedGoogleFormSchema;
        error?: string;
      };

      if (!res.ok || !json.ok || !json.schema) {
        // Still allow linking URL directly even if form is restricted/sign-in-only
        if (mode === 'link-current') {
          onUpdateForm({
            ...activeForm,
            googleFormUrl: validated.normalizedUrl || raw,
            googleFormId: validated.apiFormId || activeForm.googleFormId,
          });
          onToast(
            `${json.error || 'Linked Google Form URL.'} (You can still pull responses via Sign in with Google or Linked Sheet.)`,
            'info'
          );
          return;
        }
        throw new Error(json.error || 'Unable to scrape Google Form.');
      }

      const schema = json.schema;
      const resolvedFields =
        schema.fields.length > 0
          ? schema.fields
          : [
              { id: 'fullName', label: 'Full Name', type: 'text' as const, required: true },
              { id: 'email', label: 'Email Address', type: 'email' as const, required: true },
            ];

      if (mode === 'import-new') {
        const newForm: DeptForm = {
          id: `form-gf-${Date.now()}`,
          title: schema.title || 'Imported Google Form',
          description:
            schema.description ||
            `Imported & synced from Google Forms for ${settings.departmentName || 'Department'}.`,
          category: 'Google Form',
          status: 'Active',
          deadline: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
          venue: settings.departmentName || 'Main Campus',
          maxResponses: null,
          preventDuplicates: true,
          createdAt: new Date().toISOString(),
          googleFormId: schema.apiFormId || validated.apiFormId,
          googleFormUrl: schema.responderUri || validated.normalizedUrl,
          fields: resolvedFields,
          announcements: { formal: '', friendly: '', urgent: '' },
        };
        onAddForm(newForm);
        onToast(
          `Scraped "${newForm.title}" with ${newForm.fields.length} field(s) from Google Forms!`,
          'success'
        );
      } else {
        onUpdateForm({
          ...activeForm,
          googleFormUrl: schema.responderUri || validated.normalizedUrl,
          googleFormId: schema.apiFormId || validated.apiFormId || activeForm.googleFormId,
          fields: schema.fields.length > 0 ? schema.fields : activeForm.fields,
        });
        onToast(
          `Linked Google Form and synced ${schema.fields.length} scraped field(s) into "${activeForm.title}".`,
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Form scrape failed.', 'error');
    } finally {
      setIsScrapingForm(false);
    }
  };

  const handleSaveLinksOnly = () => {
    const patch: Partial<DeptForm> = {};
    if (formUrlInput.trim()) {
      const vf = validateGoogleFormUrl(formUrlInput.trim());
      if (!vf.ok) {
        onToast(vf.error || 'Invalid Google Form URL.', 'warning');
        return;
      }
      patch.googleFormUrl = vf.normalizedUrl;
      if (vf.apiFormId) patch.googleFormId = vf.apiFormId;
    } else {
      patch.googleFormUrl = undefined;
      patch.googleFormId = undefined;
    }

    if (sheetUrlInput.trim()) {
      const vs = validateGoogleSheetUrl(sheetUrlInput.trim());
      if (!vs.ok) {
        onToast(vs.error || 'Invalid Google Sheet URL.', 'warning');
        return;
      }
      patch.googleSheetUrl = vs.normalizedUrl;
      patch.googleSheetId = vs.spreadsheetId;
    } else {
      patch.googleSheetUrl = undefined;
      patch.googleSheetId = undefined;
    }

    onUpdateForm({ ...activeForm, ...patch });
    onToast('Saved Google Form & Sheet connection links.', 'success');
  };

  const handleImportCsvResponses = (rawCsv: string) => {
    if (!rawCsv.trim()) {
      onToast('Paste CSV response text or upload a Google Forms CSV file first.', 'warning');
      return;
    }
    const titled = parseCsvToTitledResponses(rawCsv);
    if (titled.length === 0) {
      onToast('No valid response rows found in CSV. Include a header row and at least 1 data row.', 'warning');
      return;
    }
    const mapped = mapTitledResponsesToRecords(
      activeForm,
      titled,
      formRecords,
      settings.refPrefix
    );
    const added = onMergeRecords(mapped);
    setCsvText('');
    setShowCsvImporter(false);
    onToast(
      added > 0
        ? `Imported ${added} Google Form response(s) into "${activeForm.title}"!`
        : `Parsed ${titled.length} row(s) — all entries were already present in Records.`,
      added > 0 ? 'success' : 'info'
    );
  };

  const handleCsvFileUpload = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      handleImportCsvResponses(String(reader.result || ''));
      if (csvFileRef.current) csvFileRef.current.value = '';
    };
    reader.readAsText(file);
  };

  const handlePushMetadataToGoogleForm = async () => {
    setConfirmPushMetaOpen(false);
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace to update the linked Google Form.', 'info');
      return;
    }
    setIsPushingMeta(true);
    try {
      await updateLiveGoogleFormInfo(activeForm, token);
      onToast('Updated linked Google Form title & description.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update Google Form.', 'error');
    } finally {
      setIsPushingMeta(false);
    }
  };

  const handleBrowseMyGoogleForms = async () => {
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      onToast('Sign in with your Gmail account to browse your Google Forms.', 'info');
      return;
    }
    setShowMyFormsDrawer(true);
    setLoadingMyForms(true);
    try {
      const list = await listMyGoogleDriveFiles(token, { mimeFilter: 'forms', pageSize: 25 });
      setMyGoogleForms(list);
      if (list.length === 0) {
        onToast('No Google Forms were found in your connected Google Drive.', 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load your Google Forms.', 'error');
    } finally {
      setLoadingMyForms(false);
    }
  };

  const handleImportOwnedGoogleForm = async (file: GoogleDriveFileItem) => {
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      return;
    }
    setImportingFormId(file.id);
    try {
      const structure = await fetchGoogleFormStructureViaApi(file.id, token);
      const resolvedFields =
        structure.fields.length > 0
          ? structure.fields
          : [
              { id: 'fullName', label: 'Full Name', type: 'text' as const, required: true },
              { id: 'email', label: 'Email Address', type: 'email' as const, required: true },
            ];

      const newForm: DeptForm = {
        id: `form-gf-${Date.now()}`,
        title: structure.title || file.name || 'Imported Google Form',
        description:
          structure.description ||
          `Connected directly from Google Forms for ${settings.departmentName || 'Department'}.`,
        category: 'Google Form',
        status: 'Active',
        deadline: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
        venue: settings.departmentName || 'Main Campus',
        maxResponses: null,
        preventDuplicates: true,
        createdAt: new Date().toISOString(),
        googleFormId: structure.formId,
        googleFormUrl: structure.responderUri,
        googleSheetId: structure.linkedSheetId,
        googleSheetUrl: structure.linkedSheetId
          ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(structure.linkedSheetId)}/edit`
          : undefined,
        fields: resolvedFields,
        announcements: { formal: '', friendly: '', urgent: '' },
      };

      onAddForm(newForm);

      let importedCount = 0;
      try {
        const pulled = await fetchLiveGoogleFormResponses(newForm, token, [], settings.refPrefix);
        if (pulled.imported.length > 0) {
          importedCount = onMergeRecords(pulled.imported);
        }
      } catch {
        // Form imported successfully even if response pull has 0 or restricted access
      }

      setShowMyFormsDrawer(false);
      onToast(
        importedCount > 0
          ? `Imported "${newForm.title}" and synced ${importedCount} live response(s)!`
          : `Imported "${newForm.title}" with ${newForm.fields.length} field(s) from your Google account.`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to import Google Form.', 'error');
    } finally {
      setImportingFormId(null);
    }
  };

  const openInlineEdit = (rec: FormRecord) => {
    setEditingRecord(rec);
    setEditDraft({ ...rec.data });
    setEditStatus(rec.status);
  };

  const saveInlineEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRecord) return;
    onUpdateRecord({
      ...editingRecord,
      data: editDraft,
      status: editStatus,
      syncState: activeForm.googleSheetId ? 'Sync Pending' : editingRecord.syncState,
    });
    setEditingRecord(null);
    onToast('Updated Google Form response record.', 'success');
  };

  const cycleStatus = (rec: FormRecord) => {
    const next: RecordStatus =
      rec.status === 'Pending' ? 'Verified' : rec.status === 'Verified' ? 'Flagged' : 'Pending';
    onUpdateRecord({ ...rec, status: next });
    onToast(`Marked entry as ${next}.`, 'success');
  };

  return (
    <div className="p-5 sm:p-6 space-y-6" data-testid="google-forms-hub-panel">
      {/* 1. Primary Google Forms & Sheets Action Deck */}
      <div className="rounded-2xl border border-sky-200/80 bg-luminous-banner p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-bold text-[var(--brand-text-on-soft)]">
              <Globe className="w-4 h-4 text-[var(--brand-primary)]" />
              Google Forms Creator, Scraper &amp; Full Response Command Center
            </div>
            <p className="text-xs text-slate-600">
              Create a real Google Form, scrape any existing Google Form or linked Sheet URL, view it live, and manage every response with full edit, verify, certificate &amp; Sheet sync access.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="gforms-browse-my-forms-btn"
              onClick={handleBrowseMyGoogleForms}
              disabled={readOnly || loadingMyForms}
              className="min-h-[40px] px-3.5 rounded-xl border border-sky-200 bg-white hover:bg-sky-50 disabled:opacity-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <FolderOpen className="w-4 h-4 text-[var(--brand-primary)]" />
              {loadingMyForms ? 'Loading Forms…' : 'Browse My Google Forms'}
            </button>
            <button
              type="button"
              data-testid="gforms-publish-create-btn"
              onClick={onRequestPublishSync}
              disabled={readOnly || isSyncingWorkspace}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
            >
              <CloudUpload className="w-4 h-4" />
              {isSyncingWorkspace
                ? 'Syncing Google Workspace…'
                : activeForm.googleFormUrl
                  ? 'Push & Sync to Google Sheet'
                  : 'Create Live Google Form & Sheet'}
            </button>
            {activeForm.googleFormId && (
              <button
                type="button"
                disabled={readOnly || isPushingMeta}
                onClick={() => setConfirmPushMetaOpen(true)}
                className="min-h-[40px] px-3.5 rounded-xl border border-sky-200 bg-white hover:bg-sky-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                {isPushingMeta ? 'Updating Form…' : 'Sync Form Info'}
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Drawer: My Google Forms from Connected Gmail Account */}
        {showMyFormsDrawer && (
          <div
            data-testid="gforms-my-forms-drawer"
            className="rounded-xl border border-sky-200/90 bg-white p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-slate-900">
                  My Google Forms (Connected Gmail Account)
                </p>
                <p className="text-[11px] text-slate-500">
                  Import any private or public Google Form you own along with all live responses in one click.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMyFormsDrawer(false)}
                aria-label="Close My Google Forms drawer"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {loadingMyForms ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Loading Google Forms from your Google Drive…
              </p>
            ) : myGoogleForms.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No Google Forms found in this Google account yet.
              </p>
            ) : (
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
                {myGoogleForms.map((file) => (
                  <div
                    key={file.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">{file.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono-tabular">
                        {file.modifiedTime
                          ? `Modified ${new Date(file.modifiedTime).toLocaleDateString()}`
                          : 'Google Form'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {/^https?:\/\//i.test(String(file.webViewLink || '').trim()) && (
                        <a
                          href={String(file.webViewLink).trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-600 inline-flex items-center gap-1"
                        >
                          Open
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={importingFormId === file.id}
                        onClick={() => handleImportOwnedGoogleForm(file)}
                        className="min-h-[30px] px-3 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-[11px] font-semibold whitespace-nowrap"
                      >
                        {importingFormId === file.id ? 'Importing…' : 'Import & Pull Responses'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Status Links Bar */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-white/80 bg-white/95 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Linked Google Form URL
              </span>
              {activeForm.googleFormUrl && (
                <div className="flex items-center gap-2">
                  {embedUrl && (
                    <button
                      type="button"
                      data-testid="gforms-toggle-embed-btn"
                      onClick={() => setShowLiveEmbed((v) => !v)}
                      className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1"
                    >
                      <Eye className="w-3 h-3" />
                      {showLiveEmbed ? 'Hide Form Preview' : 'View Live Form'}
                    </button>
                  )}
                  {/^https?:\/\//i.test(String(activeForm.googleFormUrl || '').trim()) && (
                    <a
                      href={String(activeForm.googleFormUrl).trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-semibold text-blue-600 hover:underline inline-flex items-center gap-0.5"
                    >
                      Open
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
            <input
              type="url"
              data-testid="gforms-url-input"
              value={formUrlInput}
              onChange={(e) => setFormUrlInput(e.target.value)}
              placeholder="https://docs.google.com/forms/d/.../viewform or https://forms.gle/..."
              aria-label="Google Form URL to link or scrape"
              className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white px-3 text-xs font-mono-tabular text-slate-800 focus:outline-none focus:border-[var(--brand-primary)]"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="gforms-scrape-import-btn"
                disabled={readOnly || isScrapingForm || !formUrlInput.trim()}
                onClick={() => handleScrapeGoogleForm('import-new')}
                className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-border)]/60 border border-[var(--brand-border)] disabled:opacity-45 text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                {isScrapingForm ? 'Scraping Form…' : 'Scrape as New Form'}
              </button>
              <button
                type="button"
                data-testid="gforms-scrape-link-current-btn"
                disabled={readOnly || isScrapingForm || !formUrlInput.trim()}
                onClick={() => handleScrapeGoogleForm('link-current')}
                className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Link2 className="w-3.5 h-3.5" />
                Scrape &amp; Link Here
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-white/80 bg-white/95 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                Linked Google Sheet (Responses Scraper)
              </span>
              {/^https?:\/\//i.test(String(activeForm.googleSheetUrl || '').trim()) && (
                <a
                  href={String(activeForm.googleSheetUrl).trim()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-semibold text-emerald-700 hover:underline inline-flex items-center gap-0.5"
                >
                  Open Sheet
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            <input
              type="url"
              data-testid="gsheet-url-input"
              value={sheetUrlInput}
              onChange={(e) => setSheetUrlInput(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/.../edit"
              aria-label="Linked Google Sheet URL for response scraping"
              className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white px-3 text-xs font-mono-tabular text-slate-800 focus:outline-none focus:border-emerald-600"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="gsheet-scrape-responses-btn"
                disabled={isScrapingResponses || !sheetUrlInput.trim()}
                onClick={() => scrapeLinkedSheetResponses()}
                className="min-h-[34px] px-3 rounded-lg bg-emerald-50 hover:bg-emerald-100/80 border border-emerald-200 disabled:opacity-45 text-emerald-800 text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Database className="w-3.5 h-3.5" />
                {isScrapingResponses ? 'Scraping Sheet…' : 'Scrape Sheet Responses'}
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={handleSaveLinksOnly}
                className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
              >
                Save Links
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Optional Live Embedded Google Form Viewer */}
      {showLiveEmbed && embedUrl && (
        <div
          data-testid="gforms-live-embed-container"
          className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs"
        >
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800">
              Live Google Form View — {activeForm.title}
            </span>
            <button
              type="button"
              onClick={() => setShowLiveEmbed(false)}
              className="text-xs font-semibold text-slate-500 hover:text-slate-900 inline-flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              Close View
            </button>
          </div>
          <iframe
            title={`Live Google Form — ${activeForm.title}`}
            src={embedUrl}
            className="w-full h-[540px] border-0 bg-white"
            sandbox="allow-forms allow-scripts allow-same-origin allow-popups"
          />
        </div>
      )}

      {/* 3. Live Responses Sync Bar + CSV Importer */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 sm:px-5 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Google Form Data &amp; Responses Manager (
              <span className="font-mono-tabular">{formRecords.length}</span>)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Full management access: scrape/pull live responses, verify, edit any field, generate certificates, delete entries, or push updates back to Google Sheets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="forms-pull-responses-btn"
              onClick={() => handlePullAndScrapeAll(false)}
              disabled={isPullingResponses || isScrapingResponses}
              className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:opacity-90 disabled:opacity-45 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  isPullingResponses || isScrapingResponses ? 'animate-spin' : ''
                }`}
              />
              {isPullingResponses || isScrapingResponses
                ? 'Syncing…'
                : 'Pull & Scrape Live Responses'}
            </button>

            <button
              type="button"
              data-testid="gforms-csv-import-toggle-btn"
              onClick={() => setShowCsvImporter((v) => !v)}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Import CSV
            </button>

            <label className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={autoSyncEnabled}
                onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
              />
              Auto-Sync 30s
            </label>

            <button
              type="button"
              onClick={() => onOpenFullRecords(activeForm.id)}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              Full Sheet
            </button>
          </div>
        </div>

        {/* Collapsible Google Forms CSV Upload / Paste Drawer */}
        {showCsvImporter && (
          <div
            data-testid="gforms-csv-importer"
            className="p-4 sm:p-5 bg-slate-50/90 border-b border-slate-200 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-slate-900">
                  Import Google Form Responses CSV (Upload or Paste)
                </p>
                <p className="text-[11px] text-slate-600">
                  In Google Forms → Responses → click &ldquo;Download responses (.csv)&rdquo; or copy rows from Google Sheets and import them straight into UETMEvents.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={csvFileRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => handleCsvFileUpload(e.target.files?.[0] || null)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => csvFileRef.current?.click()}
                  className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload .CSV File
                </button>
              </div>
            </div>
            <textarea
              rows={4}
              data-testid="gforms-csv-textarea"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={'Timestamp,Full Name,Registration No,Email Address\n2026-11-27 10:00:00,Ayesha Khan,CS-2026-201,ayesha@uetm.edu.pk'}
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs font-mono-tabular text-slate-800 focus:outline-none focus:border-[var(--brand-primary)]"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCsvImporter(false)}
                className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="gforms-csv-import-submit-btn"
                onClick={() => handleImportCsvResponses(csvText)}
                className="min-h-[34px] px-4 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold"
              >
                Parse &amp; Import Responses
              </button>
            </div>
          </div>
        )}

        {/* Filter Bar */}
        <div className="px-4 sm:px-5 py-3 bg-slate-50/50 border-b border-slate-100 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={respSearch}
              onChange={(e) => setRespSearch(e.target.value)}
              placeholder="Search Google Form responses by name, email, Reg No…"
              aria-label="Search Google Form responses"
              className="w-full min-h-[36px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[var(--brand-primary)]"
            />
          </div>
          <select
            aria-label="Filter Google Form responses by status"
            value={respStatus}
            onChange={(e) => setRespStatus(e.target.value as 'All' | RecordStatus)}
            className="min-h-[36px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700"
          >
            <option value="All">All Status ({formRecords.length})</option>
            <option value="Verified">Verified</option>
            <option value="Pending">Pending</option>
            <option value="Flagged">Flagged</option>
          </select>
        </div>

        {/* Full-Access Managed Responses Table */}
        {filteredResponses.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-800">No responses loaded yet</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Publish to Google Forms, paste your linked Google Sheet URL to scrape responses, or click <strong>Import CSV</strong> above to manage responses directly here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">#</th>
                  {activeForm.fields.slice(0, 4).map((f) => (
                    <th key={f.id} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                      {f.label}
                    </th>
                  ))}
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">
                    Full Access Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredResponses.map((rec, idx) => (
                  <tr
                    key={rec.id}
                    data-testid="gforms-response-row"
                    className="hover:bg-slate-50/80 transition-colors"
                  >
                    <td className="px-4 py-3 font-mono-tabular text-slate-500 whitespace-nowrap">
                      {idx + 1}
                    </td>
                    {activeForm.fields.slice(0, 4).map((f, cIdx) => (
                      <td
                        key={f.id}
                        title={rec.data[f.id] || ''}
                        className={`px-3 py-3 max-w-[180px] truncate ${
                          cIdx === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'
                        }`}
                      >
                        <ParticipantFieldValue field={f} value={rec.data[f.id]} />
                      </td>
                    ))}
                    <td className="px-3 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => cycleStatus(rec)}
                        title="Click to cycle Verified / Flagged / Pending"
                        className={`px-2 py-0.5 rounded-md font-semibold text-[11px] border transition-colors ${
                          rec.status === 'Verified'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : rec.status === 'Flagged'
                              ? 'bg-red-50 border-red-200 text-red-700'
                              : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {rec.status}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onOpenRecordDetail(rec.id)}
                          aria-label={`View entry ${rec.data.fullName || rec.id}`}
                          className="min-h-[30px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenRecordCert(rec.id)}
                          aria-label={`Certificate for ${rec.data.fullName || rec.id}`}
                          className="min-h-[30px] px-2 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          <Award className="w-3.5 h-3.5" />
                          Cert
                        </button>
                        {!readOnly && (
                          <>
                            <button
                              type="button"
                              onClick={() => openInlineEdit(rec)}
                              aria-label={`Edit response ${rec.data.fullName || rec.id}`}
                              className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {onDeleteRecords && (
                              <button
                                type="button"
                                onClick={() => setDeleteTargetId(rec.id)}
                                aria-label={`Delete response ${rec.data.fullName || rec.id}`}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg border border-red-100 bg-red-50/70 text-red-600 hover:bg-red-100"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Inline Edit Response Modal */}
      {editingRecord && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit Google Form response"
        >
          <div className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Edit Google Form Response</h3>
              <button
                type="button"
                onClick={() => setEditingRecord(null)}
                aria-label="Close response editor"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={saveInlineEdit} className="overflow-y-auto p-5 space-y-3.5">
              {activeForm.fields.map((f) => (
                <div key={f.id}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {f.label}
                  </label>
                  <input
                    type="text"
                    value={editDraft[f.id] ?? ''}
                    onChange={(e) =>
                      setEditDraft((prev) => ({ ...prev, [f.id]: e.target.value }))
                    }
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 px-3 text-xs text-slate-900"
                  />
                </div>
              ))}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Verification Status
                </label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as RecordStatus)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
                >
                  <option value="Verified">Verified</option>
                  <option value="Pending">Pending</option>
                  <option value="Flagged">Flagged</option>
                </select>
              </div>
              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingRecord(null)}
                  className="min-h-[38px] px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmPushMetaOpen}
        title="Update Linked Google Form Details?"
        description={`This will push the current title ("${activeForm.title}") and description to your linked Google Form.`}
        confirmLabel="Update Google Form"
        onConfirm={handlePushMetadataToGoogleForm}
        onCancel={() => setConfirmPushMetaOpen(false)}
      />

      <ConfirmDialog
        open={deleteTargetId !== null}
        title="Delete Response Record?"
        description="This entry will be removed from this form's managed responses list."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (deleteTargetId && onDeleteRecords) {
            onDeleteRecords([deleteTargetId]);
          }
          setDeleteTargetId(null);
        }}
        onCancel={() => setDeleteTargetId(null)}
      />
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Brain,
  CheckCircle2,
  CloudUpload,
  Download,
  Edit3,
  Eye,
  ImagePlus,
  LayoutGrid,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CertificateDeliveryStatus,
  DeptForm,
  DeptSettings,
  ExternalRecordFilter,
  FormRecord,
  RecordAttachment,
  RecordStatus,
  WorkspaceRole,
} from '../types';
import {
  detectDuplicateRecords,
  filterAndSortRecords,
  validateRecordInput,
} from '../utils/deptLogic';
import { getWorkspaceAccessToken, syncFormToGoogleSheet } from '../services/workspaceAuth';
import { dispatchParticipantCertificate } from '../services/certificateDispatch';
import { readAndCompressImage } from '../utils/imageUpload';
import { ConfirmDialog } from './ConfirmDialog';
import { RecordDetailModal } from './RecordDetailModal';
import { CertificatePreviewModal } from './CertificatePreviewModal';

interface RecordsViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  role?: WorkspaceRole;
  workspaceUser?: { displayName: string | null; email: string | null } | null;
  isPullingResponses?: boolean;
  onPullResponses?: (
    formId?: string,
    opts?: { includeGoogle?: boolean; interactive?: boolean }
  ) => Promise<{ addedCount: number; mergedRecords: FormRecord[] }>;
  externalFilter?: ExternalRecordFilter | null;
  onClearExternalFilter?: () => void;
  onSelectForm: (formId: string) => void;
  onAddRecord: (
    formId: string,
    data: Record<string, string>,
    status: RecordStatus,
    notes?: string,
    attachments?: RecordAttachment[]
  ) => void;
  onUpdateRecord: (record: FormRecord) => void;
  onDeleteRecords: (recordIds: string[]) => void;
  onUpdateForm: (form: DeptForm) => void;
  onOpenExport: (formId: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
}

interface HighThinkingInsight {
  summary: string;
  duplicates: string[];
  missingFlags: string[];
  executiveBullets: string[];
  recommendations: string[];
}

export const RecordsView: React.FC<RecordsViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  role = 'Admin',
  workspaceUser = null,
  isPullingResponses = false,
  onPullResponses,
  externalFilter,
  onClearExternalFilter,
  onSelectForm,
  onAddRecord,
  onUpdateRecord,
  onDeleteRecords,
  onUpdateForm,
  onOpenExport,
  onToast,
  onRequestGoogleSignIn,
}) => {
  const readOnly = role === 'Viewer';
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'table'
  );
  const [search, setSearch] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [certFilter, setCertFilter] = useState<'All' | CertificateDeliveryStatus>('All');
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'submittedAt' | 'name' | 'status'>('submittedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);

  // Natural Language AI Filter
  const [aiQuery, setAiQuery] = useState('');
  const [aiFiltering, setAiFiltering] = useState(false);
  const [aiMatchedIds, setAiMatchedIds] = useState<string[] | null>(null);
  const [aiFilterExplanation, setAiFilterExplanation] = useState('');

  // High Thinking Insights
  const [analyzing, setAnalyzing] = useState(false);
  const [insight, setInsight] = useState<HighThinkingInsight | null>(null);

  // Selection, Certificate Modal & CRUD Drawer
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);
  const [certPreviewRecordId, setCertPreviewRecordId] = useState<string | null>(null);
  const [confirmBulkCertOpen, setConfirmBulkCertOpen] = useState(false);
  const [bulkSendingCerts, setBulkSendingCerts] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<FormRecord | null>(null);
  const [draftData, setDraftData] = useState<Record<string, string>>({});
  const [draftStatus, setDraftStatus] = useState<RecordStatus>('Verified');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftAttachments, setDraftAttachments] = useState<RecordAttachment[]>([]);
  const [draftUploadKind, setDraftUploadKind] = useState<RecordAttachment['kind']>('photo');
  const [draftUploading, setDraftUploading] = useState(false);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const drawerFileRef = useRef<HTMLInputElement | null>(null);

  // Confirmations
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[] | null>(null);
  const [confirmSheetSync, setConfirmSheetSync] = useState(false);
  const [isSyncingSheet, setIsSyncingSheet] = useState(false);

  const activeForm = forms.find((f) => f.id === selectedFormId) || forms[0] || null;

  // Apply external filter triggered by AI Copilot commands
  useEffect(() => {
    if (!externalFilter) return;
    if (externalFilter.formId) onSelectForm(externalFilter.formId);
    if (externalFilter.certificateFilter) setCertFilter(externalFilter.certificateFilter);
    if (externalFilter.statusFilter) setStatusFilter(externalFilter.statusFilter);
    if (typeof externalFilter.search === 'string') setSearch(externalFilter.search);
    setDuplicatesOnly(Boolean(externalFilter.duplicatesOnly));
  }, [externalFilter, onSelectForm]);

  const formRecords = useMemo(
    () => (activeForm ? records.filter((r) => r.formId === activeForm.id) : []),
    [activeForm, records]
  );

  const duplicateGroups = useMemo(
    () => (settings.autoDuplicateCheck ? detectDuplicateRecords(formRecords) : []),
    [formRecords, settings.autoDuplicateCheck]
  );

  const duplicateIdSet = useMemo(() => {
    const s = new Set<string>();
    duplicateGroups.forEach((g) => g.recordIds.forEach((id) => s.add(id)));
    return s;
  }, [duplicateGroups]);

  const getEffectiveCertStatus = (rec: FormRecord): CertificateDeliveryStatus => {
    if (rec.certificateStatus) return rec.certificateStatus;
    return activeForm?.certificateConfig?.enabled ? 'Pending' : 'Not Enabled';
  };

  const pendingCertRecords = useMemo(
    () =>
      formRecords.filter((r) => {
        const st = getEffectiveCertStatus(r);
        return st === 'Pending' || st === 'Failed';
      }),
    [formRecords, activeForm?.certificateConfig?.enabled]
  );

  const visibleRecords = useMemo(() => {
    const base = filterAndSortRecords(formRecords, {
      search,
      semester: semesterFilter,
      status: statusFilter,
      sortBy,
      sortDir,
      aiMatchedIds,
    });
    return base.filter((rec) => {
      if (certFilter !== 'All' && getEffectiveCertStatus(rec) !== certFilter) {
        return false;
      }
      if (duplicatesOnly && !duplicateIdSet.has(rec.id)) {
        return false;
      }
      return true;
    });
  }, [
    formRecords,
    search,
    semesterFilter,
    statusFilter,
    certFilter,
    duplicatesOnly,
    duplicateIdSet,
    sortBy,
    sortDir,
    aiMatchedIds,
    activeForm?.certificateConfig?.enabled,
  ]);

  const totalPages = Math.max(1, Math.ceil(visibleRecords.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedRecords = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return visibleRecords.slice(start, start + pageSize);
  }, [visibleRecords, safePage, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [activeForm?.id, search, semesterFilter, statusFilter, certFilter, duplicatesOnly, aiMatchedIds, pageSize]);

  const executeBulkSendPendingCerts = async () => {
    setConfirmBulkCertOpen(false);
    if (!activeForm || pendingCertRecords.length === 0) return;
    setBulkSendingCerts(true);
    let sentCount = 0;
    let failCount = 0;
    try {
      for (let i = 0; i < pendingCertRecords.length; i++) {
        const rec = pendingCertRecords[i];
        const res = await dispatchParticipantCertificate({
          form: activeForm,
          record: rec,
          settings,
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        });
        if (res.status === 'Sent') {
          sentCount += 1;
          onUpdateRecord({
            ...rec,
            certificateStatus: 'Sent',
            certificateId: res.certificateId,
            certificateSentAt: new Date().toISOString(),
            certificateError: undefined,
          });
        } else {
          failCount += 1;
          onUpdateRecord({
            ...rec,
            certificateStatus: 'Failed',
            certificateId: res.certificateId,
            certificateError: res.error,
          });
        }
        // Polite 250ms pacing to avoid Gmail / Apps Script rate-limit bursts
        if (i < pendingCertRecords.length - 1) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (sentCount > 0 && failCount === 0) {
        onToast(`Sent ${sentCount} certificate(s) successfully.`, 'success');
      } else if (sentCount > 0) {
        onToast(`Sent ${sentCount} certificate(s); ${failCount} failed.`, 'warning');
      } else {
        onToast(
          `Could not dispatch ${failCount} certificate(s). Connect Gmail or Universal Apps Script in Settings.`,
          'warning'
        );
      }
    } finally {
      setBulkSendingCerts(false);
    }
  };

  const openCreateDrawer = () => {
    setEditingRecord(null);
    setDraftData({});
    setDraftStatus('Verified');
    setDraftNotes('');
    setDraftAttachments([]);
    setDraftErrors({});
    setDrawerOpen(true);
  };

  const openEditDrawer = (rec: FormRecord) => {
    setEditingRecord(rec);
    setDraftData({ ...rec.data });
    setDraftStatus(rec.status);
    setDraftNotes(rec.notes || '');
    setDraftAttachments(rec.attachments || []);
    setDraftErrors({});
    setDrawerOpen(true);
  };

  const handleDraftImageUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setDraftUploading(true);
    try {
      const added: RecordAttachment[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        const att = await readAndCompressImage(file, draftUploadKind);
        added.push(att);
      }
      setDraftAttachments((prev) => [...added, ...prev]);
      onToast(`Attached ${added.length} image(s) to record.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to attach image.', 'error');
    } finally {
      setDraftUploading(false);
      if (drawerFileRef.current) drawerFileRef.current.value = '';
    }
  };

  const handleSaveRecord = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeForm) return;
    const errs = validateRecordInput(activeForm, draftData);
    if (Object.keys(errs).length > 0) {
      setDraftErrors(errs);
      onToast('Please fix highlighted required fields.', 'warning');
      return;
    }

    if (editingRecord) {
      onUpdateRecord({
        ...editingRecord,
        data: draftData,
        status: draftStatus,
        notes: draftNotes,
        attachments: draftAttachments,
        syncState: activeForm.googleSheetId ? 'Sync Pending' : 'Local Only',
      });
      onToast('Record updated and saved.', 'success');
    } else {
      onAddRecord(activeForm.id, draftData, draftStatus, draftNotes, draftAttachments);
      onToast('New record added to sheet.', 'success');
    }
    setDrawerOpen(false);
  };

  const handleRunAiFilter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeForm || !aiQuery.trim()) return;
    setAiFiltering(true);
    try {
      const res = await fetch('/api/gemini/filter-records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: aiQuery.trim(),
          fields: activeForm.fields,
          records: formRecords,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI filtering failed.');
      setAiMatchedIds(Array.isArray(data.matchedIds) ? data.matchedIds : []);
      setAiFilterExplanation(data.explanation || `Filtered by "${aiQuery.trim()}"`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to apply AI filter.', 'error');
    } finally {
      setAiFiltering(false);
    }
  };

  const handleHighThinkingAnalysis = async () => {
    if (!activeForm) return;
    setAnalyzing(true);
    setInsight(null);
    try {
      const res = await fetch('/api/gemini/analyze-records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          formTitle: activeForm.title,
          fields: activeForm.fields,
          records: formRecords,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'High-Thinking analysis failed.');
      setInsight(data);
      onToast('AI executive audit complete.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Analysis failed.', 'error');
    } finally {
      setAnalyzing(false);
    }
  };

  const executeSheetSync = async () => {
    setConfirmSheetSync(false);
    if (!activeForm) return;
    setIsSyncingSheet(true);
    try {
      const token = getWorkspaceAccessToken();
      if (!token) {
        onRequestGoogleSignIn();
        onToast('Sign in with Google Workspace to sync this table directly to Google Sheets.', 'warning');
        return;
      }
      // Pull any newly submitted Google Form / cross-account entries FIRST so we never overwrite them
      let recordsToPush = formRecords;
      if (onPullResponses) {
        const pulled = await onPullResponses(activeForm.id, {
          includeGoogle: true,
          interactive: false,
        });
        recordsToPush = pulled.mergedRecords.filter((r) => r.formId === activeForm.id);
      }
      const synced = await syncFormToGoogleSheet(activeForm, recordsToPush, token);
      onUpdateForm({
        ...activeForm,
        googleSheetId: synced.spreadsheetId,
        googleSheetUrl: synced.spreadsheetUrl,
      });
      onToast(`Synced ${recordsToPush.length} record(s) to Google Sheets.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Sheets sync failed.', 'error');
    } finally {
      setIsSyncingSheet(false);
    }
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === visibleRecords.length && visibleRecords.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(visibleRecords.map((r) => r.id));
    }
  };

  const rowPadClass = settings.tableDensity === 'compact' ? 'py-2' : 'py-3.5';

  return (
    <div className="space-y-5">
      {/* Header & Form Switcher */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="shrink-0">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 whitespace-nowrap">
                Records &amp; Sheet Manager
              </h1>
              <p className="text-xs text-slate-500">
                Full CRUD control · <span className="font-mono-tabular font-medium text-slate-700">{formRecords.length}</span> total entries
              </p>
            </div>
            {forms.length > 0 && (
              <select
                aria-label="Select form database"
                value={activeForm?.id || ''}
                onChange={(e) => {
                  onSelectForm(e.target.value);
                  setSelectedIds([]);
                  setAiMatchedIds(null);
                  setInsight(null);
                }}
                className="min-h-[42px] w-full sm:w-auto sm:max-w-sm rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800 focus:outline-none focus:border-[var(--dept-accent)]"
              >
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeForm?.certificateConfig?.enabled && (
              <button
                type="button"
                onClick={() => setConfirmBulkCertOpen(true)}
                disabled={readOnly || bulkSendingCerts || pendingCertRecords.length === 0}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-45 text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {bulkSendingCerts
                  ? 'Sending Certs…'
                  : `Bulk Send Pending (${pendingCertRecords.length})`}
              </button>
            )}

            <button
              type="button"
              onClick={handleHighThinkingAnalysis}
              disabled={analyzing || !activeForm || formRecords.length === 0}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-50 text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Brain className="w-4 h-4" />
              {analyzing ? 'Thinking…' : 'Analyze with AI'}
            </button>

            <button
              type="button"
              onClick={() => activeForm && onOpenExport(activeForm.id)}
              disabled={!activeForm}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              Export &amp; Report
            </button>

            {onPullResponses && (
              <button
                type="button"
                data-testid="pull-responses-btn"
                onClick={() =>
                  onPullResponses(activeForm?.id, { includeGoogle: true, interactive: true })
                }
                disabled={!activeForm || isPullingResponses}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-45 text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${isPullingResponses ? 'animate-spin' : ''}`} />
                {isPullingResponses ? 'Pulling…' : 'Pull Responses'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setConfirmSheetSync(true)}
              disabled={readOnly || !activeForm || isSyncingSheet}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <CloudUpload className="w-4 h-4" />
              {isSyncingSheet ? 'Syncing…' : 'Sync Sheet'}
            </button>

            <button
              type="button"
              onClick={openCreateDrawer}
              disabled={readOnly || !activeForm}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Record
            </button>
          </div>
        </div>

        {activeForm?.googleFormId && !workspaceUser && !settings.appsScriptUrl && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <span>
              This form is linked to a live Google Form. Sign in with the Google account that created it to pull responses submitted from other accounts.
            </span>
            <button
              type="button"
              onClick={onRequestGoogleSignIn}
              className="min-h-[34px] px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold whitespace-nowrap"
            >
              Connect Google &amp; Pull
            </button>
          </div>
        )}

        {/* Search, Filter & Natural Language AI Filter */}
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2.5 pt-2 border-t border-slate-100">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, Reg No, WhatsApp…"
              aria-label="Search records"
              className="w-full min-h-[42px] pl-10 pr-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--dept-accent)]"
            />
          </div>

          <div className="flex-[1.35] min-w-[260px]">
            <form onSubmit={handleRunAiFilter} className="flex gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[var(--dept-accent)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={aiQuery}
                  onChange={(e) => setAiQuery(e.target.value)}
                  placeholder='AI Filter: "6th semester without ID card"'
                  aria-label="Natural language AI record filter"
                  className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--dept-accent)]"
                />
              </div>
              <button
                type="submit"
                disabled={aiFiltering || !aiQuery.trim()}
                className="min-h-[42px] px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                {aiFiltering ? 'Filtering…' : 'AI Filter'}
              </button>
            </form>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 justify-between sm:justify-end w-full xl:w-auto shrink-0">
            <select
              aria-label="Filter by semester"
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Semesters</option>
              {['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'].map((s) => (
                <option key={s} value={s}>
                  {s} Sem
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Status</option>
              <option value="Verified">Verified</option>
              <option value="Pending">Pending</option>
              <option value="Flagged">Flagged</option>
            </select>

            <select
              aria-label="Filter by certificate status"
              value={certFilter}
              onChange={(e) => setCertFilter(e.target.value as 'All' | CertificateDeliveryStatus)}
              className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Certs</option>
              <option value="Sent">Cert: Sent</option>
              <option value="Pending">Cert: Pending</option>
              <option value="Failed">Cert: Failed</option>
              <option value="Not Enabled">Cert: Not Enabled</option>
            </select>

            <div className="inline-flex p-0.5 rounded-xl bg-slate-100 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                aria-label="Mobile card view"
                aria-pressed={viewMode === 'cards'}
                className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'cards' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Spreadsheet table view"
                aria-pressed={viewMode === 'table'}
                className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'table' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <Table2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Active AI Filter / Copilot Filter / Local Duplicate Strip */}
        {(aiMatchedIds !== null || externalFilter || duplicatesOnly || certFilter !== 'All' || duplicateGroups.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {aiMatchedIds !== null && (
                <div className="flex items-center gap-2 text-slate-700 bg-slate-100 rounded-lg px-3 py-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  <span>
                    {aiFilterExplanation} ({aiMatchedIds.length} matched)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAiMatchedIds(null);
                      setAiQuery('');
                    }}
                    className="text-slate-500 hover:text-slate-900 font-semibold ml-1"
                  >
                    Clear
                  </button>
                </div>
              )}

              {(externalFilter?.explanation || duplicatesOnly || certFilter !== 'All') && (
                <div className="flex items-center gap-2 text-[var(--brand-text-on-soft)] bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] rounded-lg px-3 py-1.5">
                  <Award className="w-3.5 h-3.5" />
                  <span>
                    {externalFilter?.explanation ||
                      (duplicatesOnly ? 'Showing duplicate records only' : `Certificate filter: ${certFilter}`)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCertFilter('All');
                      setDuplicatesOnly(false);
                      onClearExternalFilter?.();
                    }}
                    className="font-bold hover:underline ml-1"
                  >
                    Reset
                  </button>
                </div>
              )}
            </div>

            {duplicateGroups.length > 0 && (
              <div className="flex items-center gap-2 text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-3 py-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Duplicate registration detected:{' '}
                  {duplicateGroups.map((g) => `${g.value} (${g.recordIds.length}×)`).join(', ')}
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      {/* High-Thinking Loading Skeleton / Insights Panel */}
      {analyzing && (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 space-y-3 animate-pulse">
          <div className="h-4 w-56 bg-slate-200 rounded" />
          <div className="h-3 w-full bg-slate-100 rounded" />
          <div className="h-3 w-4/5 bg-slate-100 rounded" />
        </section>
      )}

      {insight && !analyzing && (
        <section className="rounded-2xl bg-white border border-[var(--dept-accent)]/40 p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">AI Executive Audit</h2>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">{insight.summary}</p>
            </div>
            <button
              type="button"
              onClick={() => setInsight(null)}
              aria-label="Dismiss analysis panel"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
              <p className="font-semibold text-slate-900 mb-2">Executive Highlights</p>
              <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                {insight.executiveBullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl bg-amber-50/70 border border-amber-200/70 p-3.5">
              <p className="font-semibold text-amber-900 mb-2">Duplicates &amp; Missing Fields</p>
              <ul className="space-y-1.5 text-amber-900/90 list-disc pl-4">
                {[...insight.duplicates, ...insight.missingFlags].length > 0 ? (
                  [...insight.duplicates, ...insight.missingFlags].map((item, i) => (
                    <li key={i}>{item}</li>
                  ))
                ) : (
                  <li>No anomalies detected.</li>
                )}
              </ul>
            </div>
            <div className="rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] p-3.5">
              <p className="font-semibold text-slate-900 mb-2">Recommended Actions</p>
              <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                {insight.recommendations.map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="rounded-xl bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs font-medium">
            <span className="font-mono-tabular font-bold">{selectedIds.length}</span> record(s) selected
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setDeleteTargetIds(selectedIds)}
              className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Selected
            </button>
          </div>
        </div>
      )}

      {/* Records Display: Table or Cards */}
      {!activeForm ? (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
          Create a form in the Forms tab to start collecting and managing records.
        </div>
      ) : visibleRecords.length === 0 ? (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
          <p className="text-sm font-semibold text-slate-800">No matching records found</p>
          <p className="text-xs text-slate-500 mt-1">
            Adjust your filters or add a new departmental record manually.
          </p>
          <button
            type="button"
            onClick={openCreateDrawer}
            className="mt-4 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] text-white text-xs font-semibold"
          >
            Add First Record
          </button>
        </div>
      ) : viewMode === 'table' ? (
        <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-600">
                  <th className="pl-4 pr-2 py-3 w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all visible records"
                      checked={selectedIds.length === visibleRecords.length && visibleRecords.length > 0}
                      onChange={toggleSelectAll}
                      className="w-4 h-4 accent-[var(--dept-accent)]"
                    />
                  </th>
                  {activeForm.fields.slice(0, 6).map((f) => (
                    <th key={f.id} className="px-3 py-3 whitespace-nowrap">
                      {f.label}
                    </th>
                  ))}
                  <th className="px-3 py-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setSortBy('status');
                        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                      }}
                      className="hover:text-slate-900"
                    >
                      Status
                    </button>
                  </th>
                  <th className="px-3 py-3 whitespace-nowrap">Certificate</th>
                  <th className="pl-3 pr-4 py-3 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs text-slate-800">
                {paginatedRecords.map((rec) => {
                  const isDupe = duplicateIdSet.has(rec.id);
                  const certStatus = getEffectiveCertStatus(rec);
                  return (
                    <tr
                      key={rec.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isDupe ? 'bg-amber-50/40' : ''
                      }`}
                    >
                      <td className={`pl-4 pr-2 ${rowPadClass}`}>
                        <input
                          type="checkbox"
                          aria-label={`Select record ${rec.data.fullName || rec.id}`}
                          checked={selectedIds.includes(rec.id)}
                          onChange={() => toggleSelectId(rec.id)}
                          className="w-4 h-4 accent-[var(--brand-primary)]"
                        />
                      </td>
                      {activeForm.fields.slice(0, 6).map((f) => {
                        const val = rec.data[f.id] || '—';
                        const isMono =
                          f.id.toLowerCase().includes('reg') ||
                          f.type === 'number' ||
                          f.type === 'phone' ||
                          f.id.toLowerCase().includes('id');
                        return (
                          <td
                            key={f.id}
                            className={`px-3 ${rowPadClass} max-w-[200px] truncate ${
                              isMono ? 'font-mono-tabular text-slate-700' : 'font-medium text-slate-900'
                            }`}
                          >
                            {val}
                          </td>
                        );
                      })}
                      <td className={`px-3 ${rowPadClass} whitespace-nowrap`}>
                        <span
                          className={`font-semibold ${
                            rec.status === 'Verified'
                              ? 'text-emerald-700'
                              : rec.status === 'Flagged'
                                ? 'text-red-600'
                                : 'text-amber-700'
                          }`}
                        >
                          {rec.status}
                          {isDupe ? ' · Dup' : ''}
                        </span>
                      </td>
                      <td className={`px-3 ${rowPadClass} whitespace-nowrap`}>
                        <button
                          type="button"
                          onClick={() => setCertPreviewRecordId(rec.id)}
                          className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                            certStatus === 'Sent'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                              : certStatus === 'Failed'
                                ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                                : certStatus === 'Pending'
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          <Award className="w-3 h-3" />
                          {certStatus}
                        </button>
                      </td>
                      <td className={`pl-3 pr-4 ${rowPadClass} text-right whitespace-nowrap`}>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setCertPreviewRecordId(rec.id)}
                            aria-label={`Certificate for ${rec.data.fullName || rec.id}`}
                            title="Preview, Download PDF/PNG & Send Certificate"
                            className="min-h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:border-[var(--brand-primary)] text-slate-700 text-[11px] font-semibold transition-colors"
                          >
                            <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                            <span>Cert</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailRecordId(rec.id)}
                            aria-label={`View verification pass for ${rec.data.fullName || rec.id}`}
                            title="Full details, QR pass, PDF & Email"
                            className="min-h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white text-[11px] font-semibold transition-colors"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            <span>Pass</span>
                            {rec.attachments && rec.attachments.length > 0 && (
                              <span className="font-mono-tabular opacity-85">({rec.attachments.length})</span>
                            )}
                          </button>
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditDrawer(rec)}
                                aria-label={`Edit ${rec.data.fullName || rec.id}`}
                                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTargetIds([rec.id])}
                                aria-label={`Delete ${rec.data.fullName || rec.id}`}
                                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {paginatedRecords.map((rec) => {
            const primary = rec.data.fullName || Object.values(rec.data)[0] || 'Record';
            const isDupe = duplicateIdSet.has(rec.id);
            return (
              <div
                key={rec.id}
                className={`rounded-2xl bg-white border p-4 space-y-3 ${
                  isDupe ? 'border-amber-300' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={`Select ${primary}`}
                      checked={selectedIds.includes(rec.id)}
                      onChange={() => toggleSelectId(rec.id)}
                      className="w-4 h-4 mt-1 accent-[var(--dept-accent)]"
                    />
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900 truncate">{primary}</h3>
                      <p className="text-xs text-slate-500 font-mono-tabular mt-0.5">
                        {rec.data.regNo || new Date(rec.submittedAt).toLocaleDateString()} ·{' '}
                        <span
                          className={
                            rec.status === 'Verified'
                              ? 'text-emerald-700 font-semibold'
                              : rec.status === 'Flagged'
                                ? 'text-red-600 font-semibold'
                                : 'text-amber-700 font-semibold'
                          }
                        >
                          {rec.status}
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setCertPreviewRecordId(rec.id)}
                      aria-label={`Certificate for ${primary}`}
                      className="min-h-[36px] px-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:border-[var(--brand-primary)] inline-flex items-center gap-1"
                    >
                      <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                      Cert
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailRecordId(rec.id)}
                      aria-label={`View details and QR pass for ${primary}`}
                      className="min-h-[36px] px-2.5 rounded-xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Pass
                    </button>
                  </div>
                </div>

                {rec.attachments && rec.attachments.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    {rec.attachments.slice(0, 3).map((att) => (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => setDetailRecordId(rec.id)}
                        className="w-11 h-11 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shrink-0"
                        title={att.name}
                      >
                        <img src={att.dataUrl} alt={att.name} className="w-full h-full object-cover" />
                      </button>
                    ))}
                    <span className="text-[11px] font-medium text-slate-500">
                      {rec.attachments.length} image{rec.attachments.length === 1 ? '' : 's'} attached
                    </span>
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 pt-2 border-t border-slate-100 text-xs">
                  {activeForm.fields.slice(1, 5).map((f) => (
                    <div key={f.id} className="min-w-0">
                      <dt className="text-[11px] text-slate-400 truncate">{f.label}</dt>
                      <dd className="text-slate-800 font-medium truncate">{rec.data[f.id] || '—'}</dd>
                    </div>
                  ))}
                </dl>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                  <span className="font-semibold">
                    Cert: {getEffectiveCertStatus(rec)}
                  </span>
                  <div className="flex items-center gap-3">
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => openEditDrawer(rec)}
                        className="text-slate-700 font-semibold hover:underline"
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setDetailRecordId(rec.id)}
                      className="text-[var(--brand-text-on-soft)] font-semibold hover:underline"
                    >
                      QR · PDF
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => setDeleteTargetIds([rec.id])}
                        className="text-red-600 font-semibold hover:underline"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Scalable Pagination Bar */}
      {activeForm && visibleRecords.length > 0 && (
        <div
          data-testid="records-pagination-bar"
          className="rounded-2xl bg-white border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600"
        >
          <div className="flex items-center gap-2">
            <span>
              Showing{' '}
              <strong className="font-mono-tabular text-slate-900">
                {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, visibleRecords.length)}
              </strong>{' '}
              of <strong className="font-mono-tabular text-slate-900">{visibleRecords.length}</strong>
            </span>
            <select
              aria-label="Records per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) as 25 | 50 | 100)}
              className="min-h-[34px] rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-700"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700"
            >
              Prev
            </button>
            <span className="font-mono-tabular font-semibold text-slate-700 px-1">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Slide-Up Add / Edit Record Drawer */}
      {drawerOpen && activeForm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-drawer-title"
        >
          <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
            <div className="sm:hidden w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 shrink-0" />
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
              <div>
                <h2 id="record-drawer-title" className="text-base font-bold text-slate-900">
                  {editingRecord ? 'Edit Record Details' : 'Add New Record'}
                </h2>
                <p className="text-xs text-slate-500">{activeForm.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close record editor"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveRecord} className="overflow-y-auto p-6 space-y-4">
              {activeForm.fields.map((field) => {
                const inputId = `drawer-field-${field.id}`;
                return (
                  <div key={field.id}>
                    <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 mb-1">
                      {field.label}
                      {field.required && <span className="text-red-600 ml-0.5">*</span>}
                    </label>
                    {field.type === 'dropdown' || field.type === 'radio' ? (
                      <select
                        id={inputId}
                        value={draftData[field.id] ?? ''}
                        onChange={(e) => {
                          setDraftData((prev) => ({ ...prev, [field.id]: e.target.value }));
                          setDraftErrors((er) => ({ ...er, [field.id]: '' }));
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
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
                        id={inputId}
                        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
                        value={draftData[field.id] ?? ''}
                        onChange={(e) => {
                          setDraftData((prev) => ({ ...prev, [field.id]: e.target.value }));
                          setDraftErrors((er) => ({ ...er, [field.id]: '' }));
                        }}
                        placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900"
                      />
                    )}
                    {draftErrors[field.id] && (
                      <p className="mt-1 text-xs text-red-600 font-medium">{draftErrors[field.id]}</p>
                    )}
                  </div>
                );
              })}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label htmlFor="drawer-status" className="block text-xs font-semibold text-slate-700 mb-1">
                    Verification Status
                  </label>
                  <select
                    id="drawer-status"
                    value={draftStatus}
                    onChange={(e) => setDraftStatus(e.target.value as RecordStatus)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value="Verified">Verified</option>
                    <option value="Pending">Pending</option>
                    <option value="Flagged">Flagged</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="drawer-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                    Admin Note
                  </label>
                  <input
                    id="drawer-notes"
                    type="text"
                    value={draftNotes}
                    onChange={(e) => setDraftNotes(e.target.value)}
                    placeholder="Optional internal remark"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
              </div>

              {/* Entry Photos & Screenshots Upload inside Editor */}
              <div className="pt-3 border-t border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-800">Entry Photo &amp; Screenshots</p>
                    <p className="text-[11px] text-slate-500">Attach participant photo or proof screenshots</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Draft attachment type"
                      value={draftUploadKind}
                      onChange={(e) => setDraftUploadKind(e.target.value as RecordAttachment['kind'])}
                      className="min-h-[34px] rounded-lg border border-slate-200 bg-slate-50 px-2 text-[11px] font-semibold text-slate-700"
                    >
                      <option value="photo">Photo</option>
                      <option value="screenshot">Screenshot</option>
                      <option value="document">ID / Doc</option>
                    </select>
                    <input
                      ref={drawerFileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleDraftImageUpload(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => drawerFileRef.current?.click()}
                      disabled={draftUploading}
                      className="min-h-[34px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      {draftUploading ? 'Uploading…' : 'Attach'}
                    </button>
                  </div>
                </div>
                {draftAttachments.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {draftAttachments.map((att) => (
                      <div key={att.id} className="relative rounded-xl border border-slate-200 overflow-hidden bg-slate-50">
                        <img src={att.dataUrl} alt={att.name} className="w-full h-16 object-cover" />
                        <button
                          type="button"
                          onClick={() =>
                            setDraftAttachments((prev) => prev.filter((item) => item.id !== att.id))
                          }
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1 right-1 w-6 h-6 rounded-full bg-slate-900/75 text-white flex items-center justify-center"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Save Record
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Entry Detail, Verification QR Code, PDF Booklet & Gmail Dispatch Modal */}
      <RecordDetailModal
        open={detailRecordId !== null}
        form={activeForm}
        record={records.find((r) => r.id === detailRecordId) || null}
        settings={settings}
        onClose={() => setDetailRecordId(null)}
        onEdit={(rec) => openEditDrawer(rec)}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
        onRequestGoogleSignIn={onRequestGoogleSignIn}
      />

      {/* Participant Certificate Preview, Download PDF/PNG & Email Dispatch Modal */}
      <CertificatePreviewModal
        open={certPreviewRecordId !== null}
        form={activeForm}
        record={records.find((r) => r.id === certPreviewRecordId) || null}
        settings={settings}
        readOnly={readOnly}
        onClose={() => setCertPreviewRecordId(null)}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
      />

      <ConfirmDialog
        open={confirmBulkCertOpen}
        title={`Bulk Generate & Email ${pendingCertRecords.length} Certificate(s)?`}
        description={`This will automatically render personalized high-resolution PDF & PNG certificates and send them via your configured email connector for all ${pendingCertRecords.length} pending/failed record(s) in "${activeForm?.title ?? ''}".`}
        confirmLabel="Generate & Send All"
        onConfirm={executeBulkSendPendingCerts}
        onCancel={() => setConfirmBulkCertOpen(false)}
      />

      <ConfirmDialog
        open={deleteTargetIds !== null}
        title={`Delete ${deleteTargetIds?.length ?? 0} Record(s)?`}
        description="Selected records will be removed from this departmental sheet. You can undo immediately via the notification toast."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (deleteTargetIds) {
            onDeleteRecords(deleteTargetIds);
            setSelectedIds((prev) => prev.filter((id) => !deleteTargetIds.includes(id)));
          }
          setDeleteTargetIds(null);
        }}
        onCancel={() => setDeleteTargetIds(null)}
      />

      <ConfirmDialog
        open={confirmSheetSync}
        title="Update Linked Google Sheet?"
        description={`This will write all ${formRecords.length} record(s) from "${activeForm?.title ?? ''}" to your Google Sheets spreadsheet.`}
        confirmLabel="Sync to Sheets"
        onConfirm={executeSheetSync}
        onCancel={() => setConfirmSheetSync(false)}
      />
    </div>
  );
};

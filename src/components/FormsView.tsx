import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDown,
  ArrowUp,
  Award,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Link2,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Share2,
  ShieldAlert,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AnnouncementTone,
  DeptForm,
  DeptSettings,
  FieldType,
  FormField,
  FormLifecycleStatus,
  FormRecord,
  WorkspaceRole,
} from '../types';
import {
  buildShareableFormUrl,
  formatAnnouncementPost,
  validateRecordInput,
} from '../utils/deptLogic';
import {
  checkDuplicateSubmission,
  evaluateFormAvailability,
} from '../utils/formLifecycle';
import {
  createLiveGoogleForm,
  getWorkspaceAccessToken,
  syncFormToGoogleSheet,
} from '../services/workspaceAuth';
import { parseFormPromptLocally } from '../utils/smartFormParser';
import { ConfirmDialog } from './ConfirmDialog';
import { CertificateStudio } from './CertificateStudio';
import { CertificatePreviewModal } from './CertificatePreviewModal';
import { RecordDetailModal } from './RecordDetailModal';
import { GoogleFormsHubPanel } from './GoogleFormsHubPanel';

export type FormsLaunchTab =
  | 'preview'
  | 'responses'
  | 'announcement'
  | 'editor'
  | 'certificates'
  | 'sync';

interface FormsViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  workspaceId?: string;
  role?: WorkspaceRole;
  initialLaunchTab?: FormsLaunchTab;
  launchTabTrigger?: number;
  isPullingResponses?: boolean;
  onPullResponses?: (
    formId?: string,
    opts?: { includeGoogle?: boolean; interactive?: boolean }
  ) => Promise<{ addedCount: number; mergedRecords: FormRecord[] }>;
  onSelectForm: (formId: string) => void;
  onAddForm: (form: DeptForm) => void;
  onUpdateForm: (form: DeptForm) => void;
  onDeleteForm: (formId: string) => void;
  onSubmitRecord: (formId: string, data: Record<string, string>) => FormRecord | void;
  onMergeRecords?: (incoming: FormRecord[]) => number;
  onUpdateRecord: (record: FormRecord) => void;
  onDeleteRecords?: (recordIds: string[]) => void;
  onOpenRecordsForForm: (formId: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
}

const QUICK_FORM_TEMPLATES: Array<{ label: string; spec: string }> = [
  {
    label: 'Event Registration',
    spec: 'Create an Event Registration form for Department Seminar with Full Name, Reg No, Semester, Section, Email, and WhatsApp Number',
  },
  {
    label: 'FYP Proposal Defense',
    spec: 'Create a FYP Proposal Defense registration form with Group Leader, Reg No, Email, Supervisor Name, Project Title, and Track',
  },
  {
    label: 'Lab Equipment Requisition',
    spec: 'Create a Lab Equipment Requisition form for Computing Lab with Student Name, Roll No, Email, Semester, Date Needed, and Hardware Item',
  },
  {
    label: 'Workshop Attendance',
    spec: 'Create a Workshop Attendance & Certificate form with Full Name, Reg No, Email, Semester, and Department',
  },
];

const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Short Text' },
  { value: 'number', label: 'Number' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'WhatsApp / Phone' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'radio', label: 'Multiple Choice' },
  { value: 'date', label: 'Date / Time' },
  { value: 'file', label: 'File Upload' },
  { value: 'location', label: 'Room / Venue' },
];

export const FormsView: React.FC<FormsViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  workspaceId,
  role = 'Admin',
  initialLaunchTab,
  launchTabTrigger,
  isPullingResponses = false,
  onPullResponses,
  onSelectForm,
  onAddForm,
  onUpdateForm,
  onDeleteForm,
  onSubmitRecord,
  onMergeRecords,
  onUpdateRecord,
  onDeleteRecords,
  onOpenRecordsForForm,
  onToast,
  onRequestGoogleSignIn,
}) => {
  const readOnly = role === 'Viewer';
  const [quickSpec, setQuickSpec] = useState('');
  const [launchTab, setLaunchTab] = useState<FormsLaunchTab>(initialLaunchTab || 'preview');
  const [tone, setTone] = useState<AnnouncementTone>('formal');
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Fillable preview state & live candidate record highlight
  const [previewValues, setPreviewValues] = useState<Record<string, string>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});
  const [recentRecordId, setRecentRecordId] = useState<string | null>(null);
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);
  const [certPreviewRecordId, setCertPreviewRecordId] = useState<string | null>(null);

  // Workspace sync / delete confirmations
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [isSyncingWorkspace, setIsSyncingWorkspace] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const launchCardRef = useRef<HTMLElement | null>(null);
  const liveRecordsRef = useRef<HTMLDivElement | null>(null);

  const activeForm = forms.find((f) => f.id === selectedFormId) || forms[0] || null;
  const activeFormRecords = useMemo(
    () =>
      activeForm
        ? [...records]
            .filter((r) => r.formId === activeForm.id)
            .sort(
              (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
            )
        : [],
    [activeForm, records]
  );
  const availability = activeForm
    ? evaluateFormAvailability(activeForm, activeFormRecords)
    : null;
  const shareUrl = activeForm
    ? buildShareableFormUrl(activeForm.id, window.location.origin, workspaceId)
    : '';
  const detailRecord = detailRecordId
    ? activeFormRecords.find((r) => r.id === detailRecordId) || null
    : null;
  const certPreviewRecord = certPreviewRecordId
    ? activeFormRecords.find((r) => r.id === certPreviewRecordId) || null
    : null;

  useEffect(() => {
    if (initialLaunchTab && launchTabTrigger) {
      setLaunchTab(initialLaunchTab);
    }
  }, [initialLaunchTab, launchTabTrigger]);

  useEffect(() => {
    if (!activeForm) return;
    setPreviewValues({});
    setPreviewErrors({});
    setAnnouncementDraft(formatAnnouncementPost(activeForm, tone, settings, window.location.origin));
  }, [activeForm?.id, activeForm?.googleFormUrl, tone, settings]);

  useEffect(() => {
    if (!shareUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(activeForm?.googleFormUrl || shareUrl, {
      width: 220,
      margin: 1,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [shareUrl, activeForm?.googleFormUrl]);

  const handleCopy = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onToast(`Copied ${label} to clipboard.`, 'success');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      onToast('Clipboard permission unavailable.', 'error');
    }
  };

  const handleQuickBuildForm = (overrideSpec?: string) => {
    const query = (overrideSpec ?? quickSpec).trim();
    if (!query) {
      onToast('Enter a form title or list of fields first, or pick a template below.', 'warning');
      return;
    }

    const data = parseFormPromptLocally({
      prompt: query,
      deptName: settings.departmentName,
      universityName: settings.universityName,
    });

    const rawFields = Array.isArray(data.fields) ? data.fields : [];
    const mappedFields: FormField[] = rawFields.map(
      (
        f: { label?: string; type?: string; required?: boolean; placeholder?: string; options?: string[] },
        idx: number
      ) => {
        const validType = FIELD_TYPES.some((ft) => ft.value === f.type)
          ? (f.type as FieldType)
          : 'text';
        const cleanId =
          (f.label || `field_${idx + 1}`)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, '') || `field_${idx + 1}`;
        return {
          id: `${cleanId}_${idx}`,
          label: f.label || `Field ${idx + 1}`,
          type: validType,
          required: Boolean(f.required),
          placeholder: f.placeholder || '',
          options: Array.isArray(f.options) && f.options.length > 0 ? f.options : undefined,
        };
      }
    );

    const parsedMax =
      typeof data.maxResponses === 'number' && Number.isFinite(data.maxResponses) && data.maxResponses > 0
        ? Math.floor(data.maxResponses)
        : null;

    const newForm: DeptForm = {
      id: `form-${Date.now()}`,
      title: data.title || 'New Departmental Form',
      description: data.description || '',
      category: data.category || 'Departmental',
      status: 'Active',
      deadline: data.deadline || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      venue: data.venue || settings.departmentName || 'Main Campus',
      maxResponses: parsedMax,
      preventDuplicates: true,
      createdAt: new Date().toISOString(),
      fields:
        mappedFields.length > 0
          ? mappedFields
          : [
              { id: 'fullName', label: 'Full Name', type: 'text', required: true },
              { id: 'regNo', label: 'Registration No', type: 'text', required: true },
            ],
      announcements: {
        formal: data.announcements?.formal || '',
        friendly: data.announcements?.friendly || '',
        urgent: data.announcements?.urgent || '',
      },
    };

    onAddForm(newForm);
    setQuickSpec('');
    setLaunchTab('preview');
    onToast(`Created "${newForm.title}" with ${newForm.fields.length} fields.`, 'success');
    setTimeout(() => {
      launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handleCreateBlankForm = () => {
    const newForm: DeptForm = {
      id: `form-${Date.now()}`,
      title: 'New Custom Form',
      description: `Registration & data collection form for ${settings.departmentName || 'Department'}. Edit title and fields below.`,
      category: 'General',
      status: 'Active',
      deadline: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      venue: settings.departmentName || 'Main Auditorium',
      maxResponses: null,
      preventDuplicates: true,
      createdAt: new Date().toISOString(),
      fields: [
        { id: 'fullName', label: 'Full Name', type: 'text', required: true, placeholder: 'Enter full name' },
        { id: 'regNo', label: 'Registration No', type: 'text', required: true, placeholder: 'REG-2026-001' },
        { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'name@organization.edu' },
        { id: 'phone', label: 'Phone Number', type: 'phone', required: true, placeholder: '+92 300 0000000' },
      ],
      announcements: { formal: '', friendly: '', urgent: '' },
    };
    onAddForm(newForm);
    setLaunchTab('editor');
    onToast('Created active manual form — customize your fields below.', 'success');
    setTimeout(() => {
      launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handlePreviewSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeForm) return;
    const avail = evaluateFormAvailability(activeForm, activeFormRecords);
    if (!avail.canAccept) {
      onToast(avail.message, 'warning');
      return;
    }
    const errors = validateRecordInput(activeForm, previewValues);
    if (Object.keys(errors).length > 0) {
      setPreviewErrors(errors);
      onToast('Please complete all required fields.', 'warning');
      return;
    }
    const dupe = checkDuplicateSubmission(activeForm, previewValues, activeFormRecords);
    if (dupe.isDuplicate) {
      onToast(
        `Duplicate ${dupe.fieldLabel || 'entry'} (${dupe.matchedValue}) blocked.`,
        'warning'
      );
      return;
    }
    const created = onSubmitRecord(activeForm.id, previewValues);
    if (created && created.id) {
      setRecentRecordId(created.id);
    }
    setPreviewValues({});
    setPreviewErrors({});
    onToast('Candidate record saved and displayed below!', 'success');
    setTimeout(() => {
      liveRecordsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
  };

  // Schema editor actions
  const handleAddField = () => {
    if (!activeForm) return;
    const newField: FormField = {
      id: `field_${Date.now().toString(36)}`,
      label: 'New Question',
      type: 'text',
      required: false,
      placeholder: 'Enter response',
    };
    onUpdateForm({ ...activeForm, fields: [...activeForm.fields, newField] });
  };

  const handleUpdateField = (fieldId: string, patch: Partial<FormField>) => {
    if (!activeForm) return;
    onUpdateForm({
      ...activeForm,
      fields: activeForm.fields.map((f) => (f.id === fieldId ? { ...f, ...patch } : f)),
    });
  };

  const handleMoveField = (index: number, delta: -1 | 1) => {
    if (!activeForm) return;
    const target = index + delta;
    if (target < 0 || target >= activeForm.fields.length) return;
    const next = [...activeForm.fields];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onUpdateForm({ ...activeForm, fields: next });
  };

  const handleRemoveField = (fieldId: string) => {
    if (!activeForm) return;
    onUpdateForm({
      ...activeForm,
      fields: activeForm.fields.filter((f) => f.id !== fieldId),
    });
  };

  const executeGoogleWorkspaceSync = async () => {
    setConfirmSyncOpen(false);
    if (!activeForm) return;
    setIsSyncingWorkspace(true);
    try {
      const token = getWorkspaceAccessToken();
      const formRecords = records.filter((r) => r.formId === activeForm.id);

      if (token) {
        let googleFormId = activeForm.googleFormId;
        let googleFormUrl = activeForm.googleFormUrl;

        if (!googleFormId) {
          const createdForm = await createLiveGoogleForm(activeForm, token);
          googleFormId = createdForm.formId;
          googleFormUrl = createdForm.responderUri;
        }

        // Pull any responses submitted on the Google Form or public link before pushing to Sheet
        let latestRecords = formRecords;
        if (onPullResponses && activeForm.googleFormId) {
          const pulled = await onPullResponses(activeForm.id, {
            includeGoogle: true,
            interactive: false,
          });
          latestRecords = pulled.mergedRecords.filter((r) => r.formId === activeForm.id);
        }

        const syncedSheet = await syncFormToGoogleSheet(activeForm, latestRecords, token);

        onUpdateForm({
          ...activeForm,
          googleFormId,
          googleFormUrl,
          googleSheetId: syncedSheet.spreadsheetId,
          googleSheetUrl: syncedSheet.spreadsheetUrl,
        });
        onToast('Synced to live Google Form & Google Sheet!', 'success');
        return;
      }

      if (settings.appsScriptUrl) {
        const res = await fetch('/api/apps-script-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webhookUrl: settings.appsScriptUrl,
            payload: {
              action: 'createFormAndSheet',
              title: activeForm.title,
              description: activeForm.description,
              fields: activeForm.fields,
            },
          }),
        });
        const result = await res.json();
        if (!res.ok || !result?.data?.ok) {
          throw new Error(result?.error || result?.data?.error || 'Apps Script sync failed.');
        }
        onUpdateForm({
          ...activeForm,
          googleFormId: result.data.googleFormId,
          googleFormUrl: result.data.googleFormUrl,
          googleSheetId: result.data.googleSheetId,
          googleSheetUrl: result.data.googleSheetUrl,
        });
        onToast('Published Google Form & Sheet via Apps Script webhook!', 'success');
        return;
      }

      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace, or paste your popup-free Apps Script Web App URL in Settings (recommended on mobile phones).', 'warning');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Forms/Sheets sync failed.';
      onToast(
        /popup|blocked/i.test(msg)
          ? 'Mobile browser blocked the Google sign-in popup. Paste your Organization Apps Script URL in Settings for popup-free mobile sync.'
          : msg,
        'error'
      );
    } finally {
      setIsSyncingWorkspace(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Departmental Form Studio & Quick Builder */}
      <section className="rounded-[24px] bg-luminous-banner border border-sky-200/80 p-5 sm:p-6 text-slate-900 shadow-[0_14px_34px_-24px_rgba(14,116,144,0.28)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight text-balance">
              Form Studio &amp; Quick Builder
            </h1>
            <p className="text-xs text-slate-600 mt-1">
              Launch a ready-made departmental template, list your fields for instant creation, or build a custom form manually.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              data-testid="open-google-forms-hub-btn"
              onClick={() => {
                setLaunchTab('sync');
                setTimeout(
                  () => launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
                  60
                );
              }}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-sky-200/90 bg-white/95 hover:bg-white text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Globe className="w-4 h-4 text-[var(--brand-primary)]" />
              Google Forms &amp; Scraper
            </button>
            <button
              type="button"
              data-testid="create-manual-form-btn"
              disabled={readOnly}
              onClick={handleCreateBlankForm}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold shadow-sm disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Plus className="w-4 h-4" />
              Create Blank Form
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <label htmlFor="quick-form-spec" className="sr-only">
              Quickly specify form title and fields
            </label>
            <input
              id="quick-form-spec"
              type="text"
              disabled={readOnly}
              value={quickSpec}
              onChange={(e) => setQuickSpec(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleQuickBuildForm();
                }
              }}
              placeholder='Quick build: e.g., "Seminar Registration with Full Name, Reg No, Email, Semester, Phone"'
              className="flex-1 min-h-[44px] rounded-xl border border-sky-200/90 bg-white/95 focus:bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 shadow-2xs focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20 focus:border-[var(--brand-primary)] transition-colors"
            />
            <button
              type="button"
              onClick={() => handleQuickBuildForm()}
              disabled={readOnly || !quickSpec.trim()}
              className="min-h-[44px] px-5 py-2 rounded-xl border border-sky-200/90 bg-white/95 hover:bg-white disabled:opacity-45 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4 text-[var(--brand-primary)]" />
              Build Form
            </button>
          </div>

          {/* Instant Departmental Templates */}
          <div className="pt-1 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-600 mr-1">Templates:</span>
            {QUICK_FORM_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                disabled={readOnly}
                onClick={() => handleQuickBuildForm(tpl.spec)}
                className="px-3 py-1.5 rounded-lg bg-white/85 hover:bg-white border border-sky-200/80 hover:border-[var(--brand-primary)] text-xs font-medium text-slate-700 hover:text-slate-950 transition-colors shadow-2xs"
              >
                + {tpl.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Form Selector Strip (Unlimited Forms with Live Status Badges) */}
      {forms.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {forms.map((form) => {
            const active = form.id === activeForm?.id;
            const formRecords = records.filter((r) => r.formId === form.id);
            const count = formRecords.length;
            const formAvail = evaluateFormAvailability(form, formRecords);
            return (
              <button
                key={form.id}
                type="button"
                onClick={() => onSelectForm(form.id)}
                className={`min-h-[48px] px-4 py-2 rounded-xl border text-left transition-colors shrink-0 ${
                  active
                    ? 'bg-white border-[var(--brand-primary)] text-slate-900 shadow-xs'
                    : 'bg-white/70 border-slate-200 text-slate-600 hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold whitespace-nowrap">{form.title}</p>
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wide shrink-0 ${
                      formAvail.canAccept
                        ? 'text-emerald-700'
                        : form.status === 'Paused'
                          ? 'text-amber-700'
                          : 'text-red-700'
                    }`}
                  >
                    {formAvail.canAccept ? 'Open' : form.status}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-mono-tabular">
                  {count}
                  {form.maxResponses ? `/${form.maxResponses}` : ''} responses · {form.status}
                  {form.certificateConfig?.enabled ? ' · Certs ON' : ''}
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* Launch Card */}
      {activeForm ? (
        <section
          ref={launchCardRef}
          className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        >
          {/* Header, Instant Live Status Switch & Segmented Sub-tabs */}
          <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-slate-100 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                  {activeForm.title}
                </h2>
                <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {availability && (
                    <span
                      data-testid="form-availability-badge"
                      className={`font-semibold ${
                        availability.canAccept
                          ? 'text-emerald-700'
                          : availability.reason === 'paused'
                            ? 'text-amber-700'
                            : 'text-red-700'
                      }`}
                    >
                      {availability.canAccept
                        ? activeForm.maxResponses
                          ? `Accepting (${activeFormRecords.length}/${activeForm.maxResponses})`
                          : 'Accepting Unlimited'
                        : availability.title}
                    </span>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{activeForm.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>Deadline <span className="font-mono-tabular text-slate-700">{activeForm.deadline || 'Open'}</span></span>
                  <span aria-hidden="true">·</span>
                  <span>Venue {activeForm.venue || 'Campus'}</span>
                  {activeForm.preventDuplicates && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Duplicate Guard ON</span>
                    </>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {/* Instant Live Status Switch */}
                <div
                  role="group"
                  aria-label="Form live status switch"
                  className="inline-flex p-0.5 rounded-xl bg-slate-100 border border-slate-200/80"
                >
                  {(
                    [
                      { status: 'Active', label: 'Active', icon: PlayCircle },
                      { status: 'Paused', label: 'Paused', icon: PauseCircle },
                      { status: 'Closed', label: 'Closed', icon: Lock },
                    ] as Array<{
                      status: FormLifecycleStatus;
                      label: string;
                      icon: React.ComponentType<{ className?: string }>;
                    }>
                  ).map((item) => {
                    const Icon = item.icon;
                    const selected = activeForm.status === item.status;
                    return (
                      <button
                        key={item.status}
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                          onUpdateForm({ ...activeForm, status: item.status });
                          onToast(`"${activeForm.title}" is now ${item.status}.`, 'info');
                        }}
                        className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-40 ${
                          selected
                            ? item.status === 'Active'
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : item.status === 'Paused'
                                ? 'bg-amber-500 text-white shadow-2xs'
                                : 'bg-red-600 text-white shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleCopy(activeForm.googleFormUrl || shareUrl, 'link', 'public form link')
                  }
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {copiedKey === 'link' ? <Check className="w-4 h-4 text-emerald-600" /> : <Link2 className="w-4 h-4" />}
                  Copy Link
                </button>
                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 text-xs font-semibold text-[var(--brand-text-on-soft)] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ExternalLink className="w-4 h-4" />
                  Open Candidate Form
                </a>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Form Launch Card views"
              className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100"
            >
              {[
                { id: 'preview', label: 'Live Preview & Entry' },
                { id: 'responses', label: `Candidate Records (${activeFormRecords.length})` },
                { id: 'announcement', label: 'Group Announcement' },
                { id: 'editor', label: 'Schema & Limits' },
                { id: 'certificates', label: 'Certificates' },
                { id: 'sync', label: 'Google Forms & Sheets' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={launchTab === t.id}
                  onClick={() => setLaunchTab(t.id as FormsLaunchTab)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    launchTab === t.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.id === 'certificates' && <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />}
                  {t.id === 'responses' && <Users className="w-3.5 h-3.5 text-[var(--brand-primary)]" />}
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Tab 1: Interactive Fillable Form Preview + QR + Live Generated Form Records */}
          {launchTab === 'preview' && (
            <div className="p-5 sm:p-6 space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <form onSubmit={handlePreviewSubmit} className="lg:col-span-8 space-y-4">
                  <div className="pb-2 border-b border-slate-100">
                    <p className="text-sm text-slate-600 leading-relaxed">{activeForm.description}</p>
                  </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {activeForm.fields.map((field) => {
                    const val = previewValues[field.id] ?? '';
                    const error = previewErrors[field.id];
                    const inputId = `preview-field-${field.id}`;
                    const fullWidth = field.type === 'radio' || field.type === 'file' || field.type === 'location';
                    return (
                      <div key={field.id} className={fullWidth ? 'sm:col-span-2' : ''}>
                        <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 mb-1.5">
                          {field.label}
                          {field.required && <span className="text-red-600 ml-0.5">*</span>}
                        </label>

                        {field.type === 'dropdown' ? (
                          <select
                            id={inputId}
                            value={val}
                            onChange={(e) => {
                              setPreviewValues((p) => ({ ...p, [field.id]: e.target.value }));
                              setPreviewErrors((er) => ({ ...er, [field.id]: '' }));
                            }}
                            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--dept-accent)]"
                          >
                            <option value="">Select {field.label}…</option>
                            {(field.options || ['Option 1', 'Option 2']).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : field.type === 'radio' ? (
                          <div className="flex flex-wrap gap-2">
                            {(field.options || ['A', 'B', 'C']).map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => {
                                  setPreviewValues((p) => ({ ...p, [field.id]: opt }));
                                  setPreviewErrors((er) => ({ ...er, [field.id]: '' }));
                                }}
                                className={`min-h-[40px] px-4 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                                  val === opt
                                    ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-primary)] text-[var(--brand-text-on-soft)]'
                                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        ) : field.type === 'file' ? (
                          <input
                            id={inputId}
                            type="file"
                            onChange={(e) => {
                              const fileName = e.target.files?.[0]?.name || '';
                              setPreviewValues((p) => ({ ...p, [field.id]: fileName }));
                              setPreviewErrors((er) => ({ ...er, [field.id]: '' }));
                            }}
                            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
                          />
                        ) : (
                          <input
                            id={inputId}
                            type={
                              field.type === 'number'
                                ? 'number'
                                : field.type === 'email'
                                  ? 'email'
                                  : field.type === 'date'
                                    ? 'date'
                                    : field.type === 'phone'
                                      ? 'tel'
                                      : 'text'
                            }
                            value={val}
                            onChange={(e) => {
                              setPreviewValues((p) => ({ ...p, [field.id]: e.target.value }));
                              setPreviewErrors((er) => ({ ...er, [field.id]: '' }));
                            }}
                            placeholder={
                              field.placeholder ||
                              (field.type === 'location'
                                ? activeForm.venue || 'Enter room or hall name'
                                : `Enter ${field.label.toLowerCase()}`)
                            }
                            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--dept-accent)]"
                          />
                        )}
                        {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
                      </div>
                    );
                  })}
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewValues({});
                      setPreviewErrors({});
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    Reset
                  </button>
                  <button
                    type="submit"
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <Send className="w-4 h-4" />
                    Submit Candidate Entry
                  </button>
                </div>
              </form>

              {/* Share & QR Sidebar */}
              <div className="lg:col-span-4 rounded-xl bg-slate-50 border border-slate-200 p-5 flex flex-col items-center text-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <QrCode className="w-4 h-4 text-[var(--dept-accent)]" />
                    Public Form QR Code
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Share this link or QR so candidates can submit entries straight into the live table below.
                  </p>
                </div>

                <div className="bg-white p-3 rounded-2xl border border-slate-200">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR code for ${activeForm.title}`}
                      className="w-44 h-44 object-contain"
                    />
                  ) : (
                    <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-400">
                      Generating QR…
                    </div>
                  )}
                </div>

                <div className="w-full space-y-2">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2 text-[11px] font-mono-tabular text-slate-600 truncate">
                    {activeForm.googleFormUrl || shareUrl}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(activeForm.googleFormUrl || shareUrl, 'qr-link', 'form URL')
                    }
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-slate-200 hover:border-[var(--dept-accent)] text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {activeForm.googleFormUrl ? 'Copy Google Form Link' : 'Copy Shareable Link'}
                  </button>
                  {activeForm.googleFormUrl && (
                    <button
                      type="button"
                      onClick={() => handleCopy(shareUrl, 'direct-link', 'direct app form link')}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[11px] font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      Copy Built-in Direct Form Link
                    </button>
                  )}
                </div>
              </div>
              </div>

              {/* Live Generated Form Records Feed (updates immediately when candidates enter data) */}
              <div
                ref={liveRecordsRef}
                data-testid="generated-form-records-panel"
                className="rounded-2xl border border-slate-200 bg-slate-50/70 overflow-hidden"
              >
                <div className="px-4 sm:px-5 py-3.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Live Candidate Records for &ldquo;{activeForm.title}&rdquo; (
                      <span className="font-mono-tabular">{activeFormRecords.length}</span>)
                    </h3>
                    <p className="text-xs text-slate-600">
                      Every entry submitted above or via the public candidate link appears here immediately.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onPullResponses && (
                      <button
                        type="button"
                        onClick={() =>
                          onPullResponses(activeForm.id, { includeGoogle: true, interactive: true })
                        }
                        disabled={isPullingResponses}
                        className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isPullingResponses ? 'animate-spin' : ''}`} />
                        {isPullingResponses ? 'Refreshing…' : 'Pull New Entries'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenRecordsForForm(activeForm.id)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <ClipboardList className="w-3.5 h-3.5" />
                      Open Full Sheet
                    </button>
                  </div>
                </div>

                {activeFormRecords.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-600">
                    No candidate records yet for this form. Submit an entry in the form above or share the public candidate link to see live records appear here instantly.
                  </div>
                ) : (
                  <div className="overflow-x-auto bg-white">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-700">
                          <th className="px-4 py-2.5 font-semibold whitespace-nowrap">#</th>
                          {activeForm.fields.slice(0, 4).map((f) => (
                            <th key={f.id} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                              {f.label}
                            </th>
                          ))}
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Status</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Entered</th>
                          <th className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeFormRecords.slice(0, 8).map((rec, idx) => {
                          const isNew = rec.id === recentRecordId;
                          return (
                            <tr
                              key={rec.id}
                              data-testid="generated-form-record-row"
                              className={
                                isNew
                                  ? 'bg-[var(--brand-soft-bg)]/60 transition-colors'
                                  : 'hover:bg-slate-50/80 transition-colors'
                              }
                            >
                              <td className="px-4 py-3 font-mono-tabular text-slate-500 whitespace-nowrap">
                                {idx + 1}
                                {isNew && (
                                  <span className="ml-1.5 text-[10px] font-bold uppercase text-[var(--brand-text-on-soft)]">
                                    New
                                  </span>
                                )}
                              </td>
                              {activeForm.fields.slice(0, 4).map((f, colIdx) => (
                                <td
                                  key={f.id}
                                  className={`px-3 py-3 max-w-[200px] truncate ${
                                    colIdx === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'
                                  }`}
                                >
                                  {rec.data[f.id] || '—'}
                                </td>
                              ))}
                              <td className="px-3 py-3 whitespace-nowrap">
                                <span
                                  className={`font-semibold ${
                                    rec.status === 'Verified'
                                      ? 'text-emerald-700'
                                      : rec.status === 'Flagged'
                                        ? 'text-red-700'
                                        : 'text-amber-800'
                                  }`}
                                >
                                  {rec.status}
                                </span>
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-slate-500 whitespace-nowrap">
                                {new Date(rec.submittedAt).toLocaleString([], {
                                  month: 'short',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setDetailRecordId(rec.id)}
                                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    View
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCertPreviewRecordId(rec.id)}
                                    className="min-h-[32px] px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <Award className="w-3.5 h-3.5" />
                                    Certificate
                                  </button>
                                  {rec.status !== 'Verified' && !readOnly && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onUpdateRecord({ ...rec, status: 'Verified' });
                                        onToast('Marked candidate record as Verified.', 'success');
                                      }}
                                      aria-label="Verify candidate record"
                                      className="min-h-[32px] px-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[11px] font-semibold inline-flex items-center gap-1"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      Verify
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {activeFormRecords.length > 8 && (
                      <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>
                          Showing latest 8 of{' '}
                          <strong className="font-mono-tabular">{activeFormRecords.length}</strong>{' '}
                          candidate records
                        </span>
                        <button
                          type="button"
                          onClick={() => setLaunchTab('responses')}
                          className="font-semibold text-[var(--brand-text-on-soft)] hover:underline"
                        >
                          View All {activeFormRecords.length} Records
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 2: Dedicated Complete Candidate Records Table for Active Form */}
          {launchTab === 'responses' && (
            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    All Candidate Entries — {activeForm.title} (
                    <span className="font-mono-tabular">{activeFormRecords.length}</span>)
                  </h3>
                  <p className="text-xs text-slate-600">
                    Full field-by-field record list with instant certificate preview and verification actions.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onPullResponses && (
                    <button
                      type="button"
                      onClick={() =>
                        onPullResponses(activeForm.id, { includeGoogle: true, interactive: true })
                      }
                      disabled={isPullingResponses}
                      className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isPullingResponses ? 'animate-spin' : ''}`} />
                      {isPullingResponses ? 'Pulling…' : 'Pull New Entries'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenRecordsForForm(activeForm.id)}
                    className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ClipboardList className="w-3.5 h-3.5" />
                    Manage &amp; Export in Records
                  </button>
                </div>
              </div>

              {activeFormRecords.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-8 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-800">
                    No candidate records submitted yet
                  </p>
                  <p className="text-xs text-slate-600 max-w-md mx-auto">
                    Switch to <strong>Live Preview &amp; Entry</strong> or share the candidate form link to collect responses. Every entry appears here immediately.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-700">
                        <th className="px-4 py-3 font-semibold whitespace-nowrap">#</th>
                        {activeForm.fields.map((f) => (
                          <th key={f.id} className="px-3 py-3 font-semibold whitespace-nowrap">
                            {f.label}
                          </th>
                        ))}
                        <th className="px-3 py-3 font-semibold whitespace-nowrap">Status</th>
                        <th className="px-3 py-3 font-semibold whitespace-nowrap">Submitted</th>
                        <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeFormRecords.map((rec, idx) => (
                        <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-3 font-mono-tabular text-slate-500">{idx + 1}</td>
                          {activeForm.fields.map((f, colIdx) => (
                            <td
                              key={f.id}
                              className={`px-3 py-3 max-w-[220px] truncate ${
                                colIdx === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'
                              }`}
                            >
                              {rec.data[f.id] || '—'}
                            </td>
                          ))}
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span
                              className={`font-semibold ${
                                rec.status === 'Verified'
                                  ? 'text-emerald-700'
                                  : rec.status === 'Flagged'
                                    ? 'text-red-700'
                                    : 'text-amber-800'
                              }`}
                            >
                              {rec.status}
                            </span>
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-slate-500 whitespace-nowrap">
                            {new Date(rec.submittedAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDetailRecordId(rec.id)}
                                className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View
                              </button>
                              <button
                                type="button"
                                onClick={() => setCertPreviewRecordId(rec.id)}
                                className="min-h-[32px] px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-[11px] font-semibold inline-flex items-center gap-1"
                              >
                                <Award className="w-3.5 h-3.5" />
                                Certificate
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Auto-Generated Group Announcement Post */}
          {launchTab === 'announcement' && (
            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 self-start">
                  {(
                    [
                      { id: 'formal', label: 'Formal Departmental' },
                      { id: 'friendly', label: 'Friendly Student Group' },
                      { id: 'urgent', label: 'Urgent Reminder' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTone(item.id)}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        tone === item.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(announcementDraft, 'post', 'announcement post')}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {copiedKey === 'post' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    Copy Post
                  </button>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(announcementDraft)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Share2 className="w-4 h-4" />
                    WhatsApp
                  </a>
                </div>
              </div>

              <label htmlFor="announcement-editor" className="sr-only">
                Group announcement message
              </label>
              <textarea
                id="announcement-editor"
                rows={9}
                value={announcementDraft}
                onChange={(e) => setAnnouncementDraft(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white p-4 text-sm text-slate-800 leading-relaxed focus:outline-none focus:border-[var(--dept-accent)]"
              />
            </div>
          )}

          {/* Tab 3: Live Form Schema Editor */}
          {launchTab === 'editor' && (
            <div className="p-5 sm:p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 pb-5 border-b border-slate-100">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Form Title</label>
                  <input
                    type="text"
                    value={activeForm.title}
                    onChange={(e) => onUpdateForm({ ...activeForm, title: e.target.value })}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Deadline</label>
                  <input
                    type="date"
                    value={activeForm.deadline}
                    onChange={(e) => onUpdateForm({ ...activeForm, deadline: e.target.value })}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={activeForm.status}
                    disabled={readOnly}
                    onChange={(e) =>
                      onUpdateForm({
                        ...activeForm,
                        status: e.target.value as DeptForm['status'],
                      })
                    }
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 bg-white"
                  >
                    <option value="Active">Active (Accepting Responses)</option>
                    <option value="Paused">Paused</option>
                    <option value="Closed">Closed</option>
                    <option value="Draft">Draft</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Venue / Location</label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={activeForm.venue}
                    onChange={(e) => onUpdateForm({ ...activeForm, venue: e.target.value })}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={activeForm.description}
                    onChange={(e) => onUpdateForm({ ...activeForm, description: e.target.value })}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
              </div>

              {/* Response Lifecycle Controls (Limits, Schedule, Duplicate Protection) */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--brand-primary)]" />
                    <h3 className="text-sm font-bold text-slate-900">
                      Response Lifecycle, Capacity Limits &amp; Protection
                    </h3>
                  </div>
                  <span className="text-xs font-mono-tabular text-slate-600">
                    Current: {activeFormRecords.length}
                    {activeForm.maxResponses ? ` / ${activeForm.maxResponses}` : ' / Unlimited'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <div>
                    <label htmlFor="lifecycle-limit-mode" className="block text-xs font-semibold text-slate-700 mb-1">
                      Response Limit
                    </label>
                    <select
                      id="lifecycle-limit-mode"
                      disabled={readOnly}
                      value={activeForm.maxResponses ? 'custom' : 'unlimited'}
                      onChange={(e) =>
                        onUpdateForm({
                          ...activeForm,
                          maxResponses: e.target.value === 'unlimited' ? null : 100,
                        })
                      }
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900"
                    >
                      <option value="unlimited">Unlimited Responses</option>
                      <option value="custom">Custom Max Limit</option>
                    </select>
                  </div>

                  {activeForm.maxResponses != null && (
                    <div>
                      <label htmlFor="lifecycle-max-count" className="block text-xs font-semibold text-slate-700 mb-1">
                        Max Submissions Allowed
                      </label>
                      <input
                        id="lifecycle-max-count"
                        type="number"
                        min={1}
                        disabled={readOnly}
                        value={activeForm.maxResponses}
                        onChange={(e) => {
                          const n = parseInt(e.target.value, 10);
                          onUpdateForm({
                            ...activeForm,
                            maxResponses: Number.isFinite(n) && n > 0 ? n : 1,
                          });
                        }}
                        className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-mono-tabular text-slate-900"
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="lifecycle-open-at" className="block text-xs font-semibold text-slate-700 mb-1">
                      Open Date/Time (Optional)
                    </label>
                    <input
                      id="lifecycle-open-at"
                      type="datetime-local"
                      disabled={readOnly}
                      value={activeForm.openAt || ''}
                      onChange={(e) => onUpdateForm({ ...activeForm, openAt: e.target.value || undefined })}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                    />
                  </div>

                  <div>
                    <label htmlFor="lifecycle-close-at" className="block text-xs font-semibold text-slate-700 mb-1">
                      Auto-Close Deadline (Optional)
                    </label>
                    <input
                      id="lifecycle-close-at"
                      type="datetime-local"
                      disabled={readOnly}
                      value={activeForm.closeAt || ''}
                      onChange={(e) => onUpdateForm({ ...activeForm, closeAt: e.target.value || undefined })}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-center">
                  <div>
                    <label htmlFor="lifecycle-closed-msg" className="block text-xs font-semibold text-slate-700 mb-1">
                      Custom &ldquo;Registrations Closed / Seats Full&rdquo; Message
                    </label>
                    <input
                      id="lifecycle-closed-msg"
                      type="text"
                      disabled={readOnly}
                      value={activeForm.closedMessage || ''}
                      onChange={(e) => onUpdateForm({ ...activeForm, closedMessage: e.target.value })}
                      placeholder="Registrations Closed — All seats have been filled."
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
                    />
                  </div>

                  <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 cursor-pointer mt-4 sm:mt-5">
                    <div>
                      <span className="block text-xs font-semibold text-slate-800">
                        Prevent Duplicate Submissions
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Blocks repeat entries by Email or Registration No
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={Boolean(activeForm.preventDuplicates)}
                      onChange={(e) =>
                        onUpdateForm({ ...activeForm, preventDuplicates: e.target.checked })
                      }
                      className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    Form Fields (<span className="tabular-nums">{activeForm.fields.length}</span>)
                  </h3>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={handleAddField}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] hover:opacity-90 disabled:opacity-40 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    Add Field
                  </button>
                </div>

                {activeForm.fields.map((field, index) => (
                  <div
                    key={field.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                      <div className="sm:col-span-5">
                        <input
                          type="text"
                          value={field.label}
                          aria-label={`Field ${index + 1} label`}
                          onChange={(e) => handleUpdateField(field.id, { label: e.target.value })}
                          className="w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <select
                          value={field.type}
                          aria-label={`Field ${index + 1} type`}
                          onChange={(e) =>
                            handleUpdateField(field.id, {
                              type: e.target.value as FieldType,
                              options:
                                (e.target.value === 'dropdown' || e.target.value === 'radio') &&
                                !field.options
                                  ? ['Option 1', 'Option 2']
                                  : field.options,
                            })
                          }
                          className="w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                        >
                          {FIELD_TYPES.map((ft) => (
                            <option key={ft.value} value={ft.value}>
                              {ft.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-2 flex items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={field.required}
                            onChange={(e) =>
                              handleUpdateField(field.id, { required: e.target.checked })
                            }
                            className="w-4 h-4 accent-[var(--dept-accent)]"
                          />
                          Required
                        </label>
                      </div>
                      <div className="sm:col-span-2 flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => handleMoveField(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move ${field.label} up`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveField(index, 1)}
                          disabled={index === activeForm.fields.length - 1}
                          aria-label={`Move ${field.label} down`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveField(field.id)}
                          aria-label={`Delete ${field.label}`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 bg-white text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {(field.type === 'dropdown' || field.type === 'radio') && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          Choices (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={(field.options || []).join(', ')}
                          onChange={(e) =>
                            handleUpdateField(field.id, {
                              options: e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                          className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-slate-100 flex justify-end">
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => setConfirmDeleteOpen(true)}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-red-200 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete This Form
                </button>
              </div>
            </div>
          )}

          {/* Tab 4: Automated Certificate Studio */}
          {launchTab === 'certificates' && (
            <CertificateStudio
              form={activeForm}
              records={records}
              settings={settings}
              readOnly={readOnly}
              onUpdateConfig={(certificateConfig) =>
                onUpdateForm({ ...activeForm, certificateConfig })
              }
              onToast={onToast}
            />
          )}

          {/* Tab 5: Google Forms Creator, Scraper & Full Response Manager */}
          {launchTab === 'sync' && (
            <GoogleFormsHubPanel
              activeForm={activeForm}
              formRecords={activeFormRecords}
              settings={settings}
              readOnly={readOnly}
              isSyncingWorkspace={isSyncingWorkspace}
              isPullingResponses={isPullingResponses}
              onRequestPublishSync={() => setConfirmSyncOpen(true)}
              onPullResponses={onPullResponses}
              onAddForm={onAddForm}
              onUpdateForm={onUpdateForm}
              onMergeRecords={onMergeRecords || (() => 0)}
              onUpdateRecord={onUpdateRecord}
              onDeleteRecords={onDeleteRecords}
              onOpenRecordDetail={setDetailRecordId}
              onOpenRecordCert={setCertPreviewRecordId}
              onOpenFullRecords={onOpenRecordsForForm}
              onRequestGoogleSignIn={onRequestGoogleSignIn}
              onToast={onToast}
            />
          )}
        </section>
      ) : (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
          <p className="text-sm font-semibold text-slate-800">No forms available</p>
          <p className="text-xs text-slate-500 mt-1">
            Use a departmental template above, scrape a Google Form link, or create a blank form.
          </p>
        </div>
      )}

      <ConfirmDialog
        open={confirmSyncOpen}
        title="Publish & Sync to Google Workspace?"
        description={`This will create/update a live Google Form and write ${
          activeForm ? records.filter((r) => r.formId === activeForm.id).length : 0
        } record(s) to a linked Google Sheet for "${activeForm?.title ?? ''}".`}
        confirmLabel="Publish & Sync"
        onConfirm={executeGoogleWorkspaceSync}
        onCancel={() => setConfirmSyncOpen(false)}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete Departmental Form?"
        description={`Deleting "${activeForm?.title ?? ''}" will permanently remove this form schema and its linked local records.`}
        confirmLabel="Delete Form"
        destructive
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          if (activeForm) onDeleteForm(activeForm.id);
        }}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      <RecordDetailModal
        open={Boolean(detailRecord && activeForm)}
        form={activeForm}
        record={detailRecord}
        settings={settings}
        onClose={() => setDetailRecordId(null)}
        onEdit={() => {
          setDetailRecordId(null);
          if (activeForm) onOpenRecordsForForm(activeForm.id);
        }}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
        onRequestGoogleSignIn={onRequestGoogleSignIn}
      />

      <CertificatePreviewModal
        open={Boolean(certPreviewRecord && activeForm)}
        form={activeForm}
        record={certPreviewRecord}
        settings={settings}
        readOnly={readOnly}
        onClose={() => setCertPreviewRecordId(null)}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
      />
    </div>
  );
};

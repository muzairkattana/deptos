import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDown,
  ArrowUp,
  Award,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Lock,
  MapPin,
  Mic,
  MicOff,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Share2,
  ShieldAlert,
  Sparkles,
  Trash2,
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
import { startSpeechDictation, type DictationHandle } from '../services/liveAudio';
import { parseFormPromptLocally } from '../utils/smartFormParser';
import { ConfirmDialog } from './ConfirmDialog';
import { CertificateStudio } from './CertificateStudio';

interface FormsViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  workspaceId?: string;
  role?: WorkspaceRole;
  isPullingResponses?: boolean;
  onPullResponses?: (
    formId?: string,
    opts?: { includeGoogle?: boolean; interactive?: boolean }
  ) => Promise<{ addedCount: number; mergedRecords: FormRecord[] }>;
  onSelectForm: (formId: string) => void;
  onAddForm: (form: DeptForm) => void;
  onUpdateForm: (form: DeptForm) => void;
  onDeleteForm: (formId: string) => void;
  onSubmitRecord: (formId: string, data: Record<string, string>) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
  onOpenMapsForForm: (formId: string) => void;
}

const PROMPT_TEMPLATES = [
  'Create an Event Registration form for AI Seminar with Full Name, Reg No, Semester, Section, WhatsApp Number, and Venue Map',
  'FYP Proposal Defense registration form banao with Group Leader, Reg No, Supervisor Name, Project Title, and Track',
  'Create a Lab Equipment Requisition form for GPU Lab with Student Name, Roll No, Semester, Date Needed, and Hardware Item',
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
  { value: 'location', label: 'Campus Location Pin' },
];

export const FormsView: React.FC<FormsViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  workspaceId,
  role = 'Admin',
  isPullingResponses = false,
  onPullResponses,
  onSelectForm,
  onAddForm,
  onUpdateForm,
  onDeleteForm,
  onSubmitRecord,
  onToast,
  onRequestGoogleSignIn,
  onOpenMapsForForm,
}) => {
  const readOnly = role === 'Viewer';
  const [prompt, setPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [launchTab, setLaunchTab] = useState<'preview' | 'announcement' | 'editor' | 'certificates' | 'sync'>('preview');
  const [tone, setTone] = useState<AnnouncementTone>('formal');
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Fillable preview state
  const [previewValues, setPreviewValues] = useState<Record<string, string>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});

  // Workspace sync / delete confirmations
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [isSyncingWorkspace, setIsSyncingWorkspace] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const dictationRef = useRef<DictationHandle | null>(null);
  const launchCardRef = useRef<HTMLElement | null>(null);

  const activeForm = forms.find((f) => f.id === selectedFormId) || forms[0] || null;
  const activeFormRecords = activeForm ? records.filter((r) => r.formId === activeForm.id) : [];
  const availability = activeForm
    ? evaluateFormAvailability(activeForm, activeFormRecords)
    : null;
  const shareUrl = activeForm
    ? buildShareableFormUrl(activeForm.id, window.location.origin, workspaceId)
    : '';

  useEffect(() => {
    return () => {
      dictationRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!activeForm) return;
    setPreviewValues({});
    setPreviewErrors({});
    setAnnouncementDraft(formatAnnouncementPost(activeForm, tone, settings, window.location.origin));
  }, [activeForm?.id, activeForm?.venueMapUrl, activeForm?.googleFormUrl, tone, settings]);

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

  const toggleDictation = () => {
    if (isDictating) {
      dictationRef.current?.stop();
      setIsDictating(false);
      return;
    }
    setIsDictating(true);
    dictationRef.current = startSpeechDictation(
      settings.voiceLanguage,
      (transcript) => {
        setPrompt(transcript);
      },
      (err) => {
        setIsDictating(false);
        onToast(err, 'warning');
      },
      () => {
        setIsDictating(false);
      }
    );
  };

  const handleGenerateForm = async (overridePrompt?: string) => {
    const query = (overridePrompt ?? prompt).trim();
    if (!query) {
      onToast('Enter or dictate a form description first.', 'warning');
      return;
    }
    setIsGenerating(true);
    try {
      let data: {
        title?: string;
        description?: string;
        category?: string;
        deadline?: string;
        maxResponses?: number | null;
        venue?: string;
        fields?: Array<{
          label?: string;
          type?: string;
          required?: boolean;
          placeholder?: string;
          options?: string[];
        }>;
        announcements?: { formal?: string; friendly?: string; urgent?: string };
        generatedBy?: string;
      };

      try {
        const res = await fetch('/api/gemini/generate-form', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: query,
            deptName: settings.departmentName,
            universityName: settings.universityName,
            language: settings.voiceLanguage,
          }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(payload.fields)) {
          throw new Error(payload.error || 'AI service busy');
        }
        data = payload;
      } catch {
        // Seamless offline / busy-network smart parser fallback so mobile form creation never fails
        data = parseFormPromptLocally({
          prompt: query,
          deptName: settings.departmentName,
          universityName: settings.universityName,
        });
      }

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
      setPrompt('');
      setLaunchTab('preview');
      onToast(
        `Created "${newForm.title}" with ${newForm.fields.length} fields${
          data.generatedBy === 'local-fallback' ? ' (Smart Offline Builder)' : ''
        }.`,
        'success'
      );
      setTimeout(() => {
        launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to generate form.', 'error');
    } finally {
      setIsGenerating(false);
    }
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
    onSubmitRecord(activeForm.id, previewValues);
    setPreviewValues({});
    setPreviewErrors({});
    onToast('Live submission recorded! View it in the Records tab.', 'success');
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
      {/* AI Voice & Text Form Generator */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900">
              AI Voice &amp; Text Form Generator
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Describe your departmental form in English or Roman Urdu to generate the live schema, QR link, and group announcement.
            </p>
          </div>
          <button
            type="button"
            data-testid="create-manual-form-btn"
            disabled={readOnly}
            onClick={handleCreateBlankForm}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] text-xs font-semibold text-[var(--brand-text-on-soft)] hover:opacity-90 disabled:opacity-40 inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Create Manual Form
          </button>
        </div>

        <div className="space-y-3">
          <label htmlFor="ai-form-prompt" className="sr-only">
            Describe the departmental form to generate
          </label>
          <textarea
            id="ai-form-prompt"
            rows={3}
            disabled={readOnly}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder='e.g., "Create an Event Registration form for AI Seminar with Full Name, Reg No, Email, Semester, and Venue Map"'
            className="w-full rounded-xl border border-slate-200 bg-slate-50/60 focus:bg-white px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/30 focus:border-[var(--brand-primary)] resize-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="button"
              disabled={readOnly}
              onClick={toggleDictation}
              className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-40 ${
                isDictating
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isDictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              {isDictating ? 'Stop Dictation' : 'Voice Dictate'}
            </button>

            <button
              type="button"
              onClick={() => handleGenerateForm()}
              disabled={readOnly || isGenerating || !prompt.trim()}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              {isGenerating ? 'Generating Form…' : 'Generate Form'}
            </button>
          </div>

          {/* Quick Prompt Starters */}
          <div className="pt-1 flex flex-wrap gap-2">
            {PROMPT_TEMPLATES.map((tpl, idx) => (
              <button
                key={idx}
                type="button"
                disabled={readOnly}
                onClick={() => setPrompt(tpl)}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-xs text-slate-700 text-left transition-colors truncate max-w-full sm:max-w-[320px]"
                title={tpl}
              >
                {tpl}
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
                <div className="flex items-center gap-2">
                  <p className="text-xs font-semibold whitespace-nowrap">{form.title}</p>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      formAvail.canAccept
                        ? 'bg-emerald-500'
                        : form.status === 'Paused'
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                    }`}
                  />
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
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-900">{activeForm.title}</h2>
                  {availability && (
                    <span
                      data-testid="form-availability-badge"
                      className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
                        availability.canAccept
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : availability.reason === 'paused'
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : 'bg-red-50 text-red-700 border border-red-200'
                      }`}
                    >
                      {availability.canAccept
                        ? activeForm.maxResponses
                          ? `Accepting (${activeFormRecords.length}/${activeForm.maxResponses})`
                          : 'Accepting Unlimited'
                        : availability.title}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {activeForm.category} · Deadline {activeForm.deadline || 'Open'} · Venue{' '}
                  {activeForm.venue || 'Campus'}
                  {activeForm.preventDuplicates ? ' · Duplicate Guard ON' : ''}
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
                <button
                  type="button"
                  onClick={() => onOpenMapsForForm(activeForm.id)}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <MapPin className="w-4 h-4" />
                  Pin Venue
                </button>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Form Launch Card views"
              className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100"
            >
              {[
                { id: 'preview', label: 'Live Preview & QR' },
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
                  onClick={() => setLaunchTab(t.id as typeof launchTab)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    launchTab === t.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.id === 'certificates' && <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />}
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Tab 1: Interactive Fillable Form Preview + QR */}
          {launchTab === 'preview' && (
            <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form onSubmit={handlePreviewSubmit} className="lg:col-span-8 space-y-4">
                <div className="pb-2 border-b border-slate-100">
                  <p className="text-sm text-slate-600 leading-relaxed">{activeForm.description}</p>
                  {activeForm.venueMapUrl && (
                    <a
                      href={activeForm.venueMapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:underline"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Open Venue Directions on Google Maps
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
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
                                ? activeForm.venue || 'Enter campus room or paste Maps link'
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
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
                  >
                    <Send className="w-4 h-4" />
                    Submit Live Test Entry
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
                    Print on notice boards or project in auditorium for instant student registration.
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

          {/* Tab 5: Google Forms & Google Sheets Sync */}
          {launchTab === 'sync' && (
            <div className="p-5 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/50">
                  <p className="text-xs font-semibold text-slate-700">Synced Google Form URL</p>
                  {activeForm.googleFormUrl ? (
                    <a
                      href={activeForm.googleFormUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 text-xs font-mono-tabular text-blue-600 hover:underline inline-flex items-center gap-1 break-all"
                    >
                      {activeForm.googleFormUrl}
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>
                  ) : (
                    <p className="mt-1.5 text-xs text-slate-500">
                      Not published to Google Forms yet. Built-in live preview &amp; local database are active.
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/50">
                  <p className="text-xs font-semibold text-slate-700">Linked Google Sheet URL</p>
                  {activeForm.googleSheetUrl ? (
                    <a
                      href={activeForm.googleSheetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 text-xs font-mono-tabular text-emerald-700 hover:underline inline-flex items-center gap-1 break-all"
                    >
                      {activeForm.googleSheetUrl}
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>
                  ) : (
                    <p className="mt-1.5 text-xs text-slate-500">
                      Not linked to a Google Sheet yet. Click Sync to create and populate automatically.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirmSyncOpen(true)}
                  disabled={isSyncingWorkspace}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] disabled:opacity-50 text-white text-sm font-semibold transition-colors"
                >
                  {isSyncingWorkspace
                    ? 'Publishing to Google Workspace…'
                    : activeForm.googleFormUrl
                      ? 'Re-Sync Sheet Responses'
                      : 'Publish to Google Forms & Sheets'}
                </button>
                {onPullResponses && (
                  <button
                    type="button"
                    data-testid="forms-pull-responses-btn"
                    onClick={() =>
                      onPullResponses(activeForm.id, { includeGoogle: true, interactive: true })
                    }
                    disabled={isPullingResponses}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-50 text-[var(--brand-text-on-soft)] text-sm font-semibold inline-flex items-center gap-2 transition-colors"
                  >
                    <RefreshCw className={`w-4 h-4 ${isPullingResponses ? 'animate-spin' : ''}`} />
                    {isPullingResponses ? 'Pulling Responses…' : 'Pull Google Form Responses'}
                  </button>
                )}
                <p className="text-xs text-slate-500">
                  Pulls entries submitted from any other Google account or public shareable link straight into Records.
                </p>
              </div>
            </div>
          )}
        </section>
      ) : (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
          <p className="text-sm font-semibold text-slate-800">No forms available</p>
          <p className="text-xs text-slate-500 mt-1">
            Generate a form above with AI or start from a blank form.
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
    </div>
  );
};

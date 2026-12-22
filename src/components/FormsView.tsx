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
  Download,
  ExternalLink,
  Eye,
  FileText,
  Link2,
  Lock,
  Maximize2,
  Minus,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  ScanText,
  Send,
  ShieldAlert,
  Trash2,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type {
  DeptForm,
  DeptSettings,
  FieldType,
  FormField,
  FormLifecycleStatus,
  FormRecord,
  RecordAttachment,
  WorkspaceRole,
} from '../types';
import {
  buildShareableFormUrl,
  validateRecordInput,
} from '../utils/deptLogic';
import {
  getResponderVisibleFields,
  injectAutoSubmissionTimestamps,
} from '../utils/importTimestampParser';
import {
  buildInternalShortFormUrl,
  readCachedShortLink,
  shortenFormShareUrl,
} from '../utils/linkShortener';
import {
  CLOSED_FORM_MESSAGE_PRESETS,
  checkDuplicateSubmission,
  evaluateFormAvailability,
} from '../utils/formLifecycle';
import { buildFormDeletionSummary } from '../utils/formDeletion';
import {
  evaluateQuotaForSubmission,
  getFieldQuotaOptionStatuses,
} from '../utils/formQuotas';
import {
  FIELD_TYPE_OPTIONS,
  isOptionBasedFieldType,
} from '../utils/formFieldValidation';
import {
  PAYMENT_CURRENCIES,
  detectPaymentFromRecordData,
  formatMoney,
  getEffectivePayment,
  inferSuggestedFeeAmount,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  resolveQuickPayParams,
  sanitizeAmount,
} from '../utils/paymentLedger';
import { ConfirmDialog } from './ConfirmDialog';
import { CertificateStudio } from './CertificateStudio';
import { CertificatePreviewModal } from './CertificatePreviewModal';
import { DynamicFormFieldInput } from './DynamicFormFieldInput';
import { FormQuotaConfigPanel } from './FormQuotaConfigPanel';
import { RecordDetailModal } from './RecordDetailModal';
import { ParticipantFieldValue } from './ParticipantFieldValue';
import { QrProjectorModal } from './QrProjectorModal';
import { SeminarClaimConfigPanel } from './SeminarClaimConfigPanel';
import {
  createRegisteredQrCertificateFormTemplate,
  createSeminarCertificateFormTemplate,
  isInstantCertificateClaimForm,
} from '../utils/seminarCertificateClaim';
import {
  downloadSeminarQrPosterPdf,
  downloadSeminarQrPosterPng,
} from '../services/qrPosterExport';

export type FormsLaunchTab =
  | 'preview'
  | 'responses'
  | 'editor'
  | 'certificates';

interface FormsViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  workspaceId?: string;
  role?: WorkspaceRole;
  restrictedCreatorMode?: boolean;
  initialLaunchTab?: FormsLaunchTab;
  launchTabTrigger?: number;
  isSyncingCloud?: boolean;
  onSyncCloud?: () => void;
  onSelectForm: (formId: string) => void;
  onAddForm: (form: DeptForm) => void;
  onUpdateForm: (form: DeptForm) => void;
  onPersistCertificateOnline?: (
    formId: string,
    config: NonNullable<DeptForm['certificateConfig']>,
    action: 'save' | 'remove'
  ) => Promise<boolean>;
  onDeleteForm: (formId: string) => void;
  onSubmitRecord: (
    formId: string,
    data: Record<string, string>,
    attachments?: RecordAttachment[]
  ) => FormRecord | void;
  onUpdateRecord: (record: FormRecord) => void;
  onOpenRecordsForForm: (formId: string) => void;
  onOpenFileImporter?: () => void;
  onOpenPageScanner?: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const FIELD_TYPES = FIELD_TYPE_OPTIONS;

export const FormsView: React.FC<FormsViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  workspaceId,
  role = 'Admin',
  restrictedCreatorMode = false,
  initialLaunchTab,
  launchTabTrigger,
  isSyncingCloud = false,
  onSyncCloud,
  onSelectForm,
  onAddForm,
  onUpdateForm,
  onPersistCertificateOnline,
  onDeleteForm,
  onSubmitRecord,
  onUpdateRecord,
  onOpenRecordsForForm,
  onOpenFileImporter,
  onOpenPageScanner,
  onToast,
}) => {
  const readOnly = role === 'Viewer';
  const [launchTab, setLaunchTab] = useState<FormsLaunchTab>(
    restrictedCreatorMode
      ? initialLaunchTab === 'preview'
        ? 'preview'
        : 'editor'
      : initialLaunchTab || 'preview'
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Fillable preview state & live candidate record highlight
  const [previewValues, setPreviewValues] = useState<Record<string, string>>({});
  const [previewAttachments, setPreviewAttachments] = useState<Record<string, RecordAttachment>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});
  const [recentRecordId, setRecentRecordId] = useState<string | null>(null);
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);
  const [certPreviewRecordId, setCertPreviewRecordId] = useState<string | null>(null);

  // Delete confirmation, Projector QR Mode & Close Form dialog
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeMessageDraft, setCloseMessageDraft] = useState('');
  const [projectorOpen, setProjectorOpen] = useState(false);
  const [posterExporting, setPosterExporting] = useState<'png' | 'pdf' | null>(null);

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
  const [shortenedLink, setShortenedLink] = useState<string>('');
  const [isShorteningLink, setIsShorteningLink] = useState<boolean>(false);
  const [useShortLink, setUseShortLink] = useState<boolean>(true);
  const shortenPromiseRef = useRef<Promise<string> | null>(null);

  const instantShortUrl = activeForm
    ? buildInternalShortFormUrl(activeForm.id, window.location.origin, workspaceId)
    : '';
  const activeShareUrl = useShortLink
    ? shortenedLink || instantShortUrl || shareUrl
    : shareUrl;

  const detailRecord = detailRecordId
    ? activeFormRecords.find((r) => r.id === detailRecordId) || null
    : null;
  const certPreviewRecord = certPreviewRecordId
    ? activeFormRecords.find((r) => r.id === certPreviewRecordId) || null
    : null;
  const deleteSummary = useMemo(
    () => buildFormDeletionSummary(activeForm, activeFormRecords.length),
    [activeForm, activeFormRecords.length]
  );

  useEffect(() => {
    if (initialLaunchTab && launchTabTrigger) {
      if (restrictedCreatorMode && (initialLaunchTab === 'responses' || initialLaunchTab === 'certificates')) {
        setLaunchTab('editor');
      } else {
        setLaunchTab(initialLaunchTab);
      }
    }
  }, [initialLaunchTab, launchTabTrigger, restrictedCreatorMode]);

  useEffect(() => {
    if (restrictedCreatorMode && (launchTab === 'responses' || launchTab === 'certificates')) {
      setLaunchTab('editor');
    }
  }, [restrictedCreatorMode, launchTab]);

  useEffect(() => {
    if (!activeForm) return;
    setPreviewValues({});
    setPreviewAttachments({});
    setPreviewErrors({});
  }, [activeForm?.id]);

  // Auto-shorten the active form's participant share link in the background
  useEffect(() => {
    if (!activeForm || !shareUrl) {
      setShortenedLink('');
      setIsShorteningLink(false);
      shortenPromiseRef.current = null;
      return;
    }

    let cancelled = false;
    const cached = readCachedShortLink(shareUrl);
    if (cached?.shortUrl) {
      setShortenedLink(cached.shortUrl);
    } else {
      setShortenedLink(instantShortUrl);
    }

    setIsShorteningLink(true);
    const pending = shortenFormShareUrl({
      formId: activeForm.id,
      longUrl: shareUrl,
      origin: window.location.origin,
      workspaceId,
    })
      .then((res) => {
        if (!cancelled) {
          setShortenedLink(res.shortUrl);
          setIsShorteningLink(false);
        }
        return res.shortUrl;
      })
      .catch(() => {
        if (!cancelled) {
          setShortenedLink(instantShortUrl || shareUrl);
          setIsShorteningLink(false);
        }
        return instantShortUrl || shareUrl;
      });

    shortenPromiseRef.current = pending;
    return () => {
      cancelled = true;
    };
  }, [activeForm?.id, shareUrl, instantShortUrl, workspaceId]);

  useEffect(() => {
    if (!activeShareUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(activeShareUrl, {
      width: 220,
      margin: 1,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [activeShareUrl]);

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

  const handleCopyFormShareLink = async (key: string) => {
    if (!activeForm || !shareUrl) return;
    let urlToCopy = shareUrl;
    if (useShortLink) {
      if (shortenPromiseRef.current) {
        urlToCopy = await shortenPromiseRef.current;
      } else {
        const res = await shortenFormShareUrl({
          formId: activeForm.id,
          longUrl: shareUrl,
          origin: window.location.origin,
          workspaceId,
        });
        urlToCopy = res.shortUrl;
        setShortenedLink(res.shortUrl);
      }
    }
    await handleCopy(
      urlToCopy,
      key,
      useShortLink ? `short form link (${urlToCopy})` : 'full form link'
    );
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

  const handleCreateSeminarCertForm = () => {
    const seminarForm = createSeminarCertificateFormTemplate(settings);
    onAddForm(seminarForm);
    setLaunchTab('editor');
    onToast(
      'Created Type 2 Walk-In Certificate Form — upload your certificate template and project the QR code!',
      'success'
    );
    setTimeout(() => {
      launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handleCreateRegisteredQrCertForm = () => {
    const defaultSource = forms.find(
      (f) => f.certificateConfig?.certificateFormMode !== 'registered_qr'
    );
    const registeredForm = createRegisteredQrCertificateFormTemplate(settings, defaultSource);
    onAddForm(registeredForm);
    setLaunchTab('editor');
    onToast(
      'Created Type 1 Registered Student QR Certificate Portal — choose your Eligibility Gate, upload your certificate template, and share the QR!',
      'success'
    );
    setTimeout(() => {
      launchCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handleExportQrPoster = async (kind: 'png' | 'pdf') => {
    if (!activeForm || !activeShareUrl) return;
    setPosterExporting(kind);
    try {
      if (kind === 'png') {
        await downloadSeminarQrPosterPng({
          form: activeForm,
          settings,
          shareUrl: activeShareUrl,
          includePin: true,
        });
        onToast('Downloaded printable QR Poster (PNG).', 'success');
      } else {
        await downloadSeminarQrPosterPdf({
          form: activeForm,
          settings,
          shareUrl: activeShareUrl,
          includePin: true,
        });
        onToast('Downloaded printable QR Poster (PDF).', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to export QR poster.', 'error');
    } finally {
      setPosterExporting(null);
    }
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
    const quotaEval = evaluateQuotaForSubmission(activeForm, previewValues, activeFormRecords);
    if (!quotaEval.allowed) {
      onToast(quotaEval.message || 'Seat quota for this department or university is full.', 'warning');
      return;
    }
    const attachedList = Object.values(previewAttachments);
    const stampedPreviewData = injectAutoSubmissionTimestamps(activeForm, previewValues).data;
    const created = onSubmitRecord(
      activeForm.id,
      stampedPreviewData,
      attachedList.length > 0 ? attachedList : undefined
    );
    if (created && created.id) {
      setRecentRecordId(created.id);
    }
    setPreviewValues({});
    setPreviewAttachments({});
    setPreviewErrors({});
    onToast('Candidate record saved and displayed below!', 'success');
    setTimeout(() => {
      liveRecordsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
  };

  // Schema editor actions — never auto-fill Field 1 / Field 2 text into user inputs
  const handleAddField = (insertAfterIndex?: number) => {
    if (!activeForm) return;
    const newField: FormField = {
      id: `field_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      label: '',
      type: 'text',
      required: false,
      placeholder: '',
    };
    const nextFields = [...activeForm.fields];
    if (
      typeof insertAfterIndex === 'number' &&
      insertAfterIndex >= 0 &&
      insertAfterIndex < nextFields.length
    ) {
      nextFields.splice(insertAfterIndex + 1, 0, newField);
    } else {
      nextFields.push(newField);
    }
    onUpdateForm({ ...activeForm, fields: nextFields });

    // Smoothly bring the newly added field into view and focus its label input
    window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(
        `[data-field-label-id="${newField.id}"]`
      );
      if (input) {
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input.focus();
      }
    }, 60);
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

  return (
    <div className="space-y-6">
      {/* Departmental Form Studio */}
      <section
        data-testid="form-studio-banner"
        className="rounded-[22px] sm:rounded-[24px] bg-luminous-banner border border-slate-200/90 p-5 sm:p-6 text-slate-900 shadow-[0_12px_32px_-24px_rgba(15,23,42,0.2)]"
      >
        <div className="flex flex-col gap-4">
          <div className="min-w-0 max-w-3xl">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight text-balance">
              {restrictedCreatorMode ? 'Form Creator Portal' : 'Form Studio'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
              {restrictedCreatorMode
                ? 'Create new forms, edit fields and schedules, open or close forms, and copy shareable links. Submitted participant responses stay private to the Admin.'
                : 'Build live online registration forms — every mobile submission streams straight into your dashboard in real time.'}
            </p>
          </div>
          <div
            data-testid="form-studio-actions"
            className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full"
          >
            <button
              type="button"
              data-testid="create-manual-form-btn"
              disabled={readOnly}
              onClick={handleCreateBlankForm}
              className="col-span-2 sm:col-span-1 min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold shadow-xs disabled:opacity-40 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0" />
              Create Blank Form
            </button>
            <button
              type="button"
              data-testid="create-seminar-cert-form-btn"
              disabled={readOnly}
              onClick={handleCreateSeminarCertForm}
              className="col-span-2 sm:col-span-1 min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold shadow-2xs disabled:opacity-40 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Award className="w-4 h-4 shrink-0" />
              Walk-In Cert Form
            </button>
            <button
              type="button"
              data-testid="create-registered-qr-cert-form-btn"
              disabled={readOnly}
              onClick={handleCreateRegisteredQrCertForm}
              className="col-span-2 sm:col-span-1 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs disabled:opacity-40 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <QrCode className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Registered QR Cert
            </button>
            {!restrictedCreatorMode && onOpenFileImporter && (
              <button
                type="button"
                disabled={readOnly}
                onClick={onOpenFileImporter}
                className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl border border-sky-200/90 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-40"
              >
                <Upload className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                Import File
              </button>
            )}
            {!restrictedCreatorMode && onOpenPageScanner && (
              <button
                type="button"
                disabled={readOnly}
                onClick={onOpenPageScanner}
                className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl border border-sky-200/90 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-40"
              >
                <ScanText className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                Page Scanner
              </button>
            )}
            {onSyncCloud && (
              <button
                type="button"
                disabled={isSyncingCloud}
                onClick={onSyncCloud}
                className="col-span-2 sm:col-span-1 min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl border border-sky-200/90 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 text-[var(--brand-primary)] shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                {isSyncingCloud ? 'Syncing…' : 'Sync Cloud'}
              </button>
            )}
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
                  {restrictedCreatorMode ? (
                    <>
                      {form.fields.length} fields · {form.status}
                    </>
                  ) : (
                    <>
                      {count}
                      {form.maxResponses ? `/${form.maxResponses}` : ''} responses · {form.status}
                      {form.certificateConfig?.enabled && form.certificateConfig?.templateDataUrl
                        ? ' · Certs ON'
                        : ''}
                    </>
                  )}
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
            <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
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
                        ? restrictedCreatorMode
                          ? 'Accepting Responses'
                          : activeForm.maxResponses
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

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 shrink-0 w-full xl:w-auto">
                {/* Instant Live Status Switch */}
                <div
                  role="group"
                  aria-label="Form live status switch"
                  className="grid grid-cols-3 sm:inline-flex p-0.5 rounded-xl bg-slate-100 border border-slate-200/80 w-full sm:w-auto"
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
                        data-testid={`form-status-${item.status.toLowerCase()}-btn`}
                        disabled={readOnly}
                        onClick={() => {
                          if (item.status === 'Closed') {
                            setCloseMessageDraft(
                              activeForm.closedMessage?.trim() ||
                                CLOSED_FORM_MESSAGE_PRESETS[0].message
                            );
                            setCloseDialogOpen(true);
                            return;
                          }
                          onUpdateForm({ ...activeForm, status: item.status });
                          onToast(`"${activeForm.title}" is now ${item.status}.`, 'info');
                        }}
                        className={`min-h-[38px] sm:min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors disabled:opacity-40 ${
                          selected
                            ? item.status === 'Active'
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : item.status === 'Paused'
                                ? 'bg-amber-500 text-white shadow-2xs'
                                : 'bg-red-600 text-white shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    data-testid="copy-short-form-link-btn"
                    onClick={() => void handleCopyFormShareLink('link')}
                    className="flex-1 sm:flex-none min-h-[42px] sm:min-h-[40px] px-3 sm:px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    {copiedKey === 'link' ? <Check className="w-4 h-4 text-emerald-600 shrink-0" /> : <Link2 className="w-4 h-4 shrink-0" />}
                    <span className="truncate">
                      {copiedKey === 'link' ? 'Short Link Copied' : useShortLink ? 'Copy Short Link' : 'Copy Link'}
                    </span>
                  </button>
                  <a
                    href={activeShareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 sm:flex-none min-h-[42px] sm:min-h-[40px] px-3 sm:px-3.5 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 text-xs font-semibold text-[var(--brand-text-on-soft)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span className="truncate sm:hidden">Open Form</span>
                    <span className="hidden sm:inline">Open Candidate Form</span>
                  </a>
                  {!readOnly && !restrictedCreatorMode && (
                    <button
                      type="button"
                      data-testid="delete-active-form-btn"
                      aria-label={`Delete ${activeForm.title}`}
                      title={`Delete "${activeForm.title}"`}
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="min-h-[42px] sm:min-h-[40px] px-3 py-2 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors shrink-0"
                    >
                      <Trash2 className="w-4 h-4 shrink-0" />
                      <span className="hidden sm:inline">Delete Form</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {activeForm.status === 'Closed' && (
              <div
                data-testid="admin-form-closed-banner"
                className="rounded-xl border border-rose-200 bg-rose-50/75 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Lock className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-rose-950">
                      Form Closed — Responders Cannot Submit
                    </p>
                    <p className="text-xs text-rose-800/90 mt-0.5 line-clamp-2">
                      Popup message shown to visitors:{' '}
                      <span className="font-medium">
                        &ldquo;
                        {activeForm.closedMessage?.trim() ||
                          'This form has been closed and is no longer accepting new responses.'}
                        &rdquo;
                      </span>
                    </p>
                  </div>
                </div>
                {!readOnly && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="edit-closed-message-btn"
                      onClick={() => {
                        setCloseMessageDraft(
                          activeForm.closedMessage?.trim() ||
                            CLOSED_FORM_MESSAGE_PRESETS[0].message
                        );
                        setCloseDialogOpen(true);
                      }}
                      className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-800 whitespace-nowrap transition-colors"
                    >
                      Edit Message
                    </button>
                    <button
                      type="button"
                      data-testid="reopen-form-btn"
                      onClick={() => {
                        onUpdateForm({ ...activeForm, status: 'Active' });
                        onToast(`"${activeForm.title}" has been reopened for responses.`, 'success');
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white whitespace-nowrap transition-colors"
                    >
                      Reopen Form
                    </button>
                  </div>
                )}
              </div>
            )}

            <div
              role="tablist"
              aria-label="Form Launch Card views"
              className={`grid ${restrictedCreatorMode ? 'grid-cols-2' : 'grid-cols-2'} sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 w-full sm:w-auto`}
            >
              {(restrictedCreatorMode
                ? [
                    { id: 'editor', label: 'Schema & Limits', desktopLabel: 'Form Builder & Limits' },
                    { id: 'preview', label: 'Preview & Share', desktopLabel: 'Form Preview & Share Link' },
                  ]
                : [
                    { id: 'preview', label: 'Preview & Entry', desktopLabel: 'Live Preview & Entry' },
                    { id: 'responses', label: `Records (${activeFormRecords.length})`, desktopLabel: `Candidate Records (${activeFormRecords.length})` },
                    { id: 'editor', label: 'Schema & Limits', desktopLabel: 'Schema & Limits' },
                    { id: 'certificates', label: 'Certificates', desktopLabel: 'Certificates' },
                  ]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={launchTab === t.id}
                  onClick={() => setLaunchTab(t.id as FormsLaunchTab)}
                  className={`min-h-[40px] sm:min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    launchTab === t.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.id === 'certificates' && <Award className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />}
                  {t.id === 'responses' && <Users className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />}
                  <span className="truncate sm:hidden">{t.label}</span>
                  <span className="hidden sm:inline">{t.desktopLabel}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Tab 1: Interactive Fillable Form Preview + QR + Live Generated Form Records */}
          {launchTab === 'preview' && (
            <div className="p-5 sm:p-6 space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <form onSubmit={handlePreviewSubmit} className="lg:col-span-8 space-y-4">
                  <div className="pb-2 border-b border-slate-100 space-y-2.5">
                    <p className="text-sm text-slate-600 leading-relaxed">{activeForm.description}</p>
                    {activeForm.paymentConfig?.enabled && (
                      <div className="rounded-xl border border-emerald-200/90 bg-emerald-50/70 px-3.5 py-2.5 flex flex-wrap items-start justify-between gap-2 text-xs">
                        <div className="flex items-start gap-2 min-w-0">
                          <Wallet className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="font-bold text-emerald-950">
                              Event Fee:{' '}
                              {activeForm.paymentConfig.amount > 0
                                ? formatMoney(
                                    activeForm.paymentConfig.amount,
                                    activeForm.paymentConfig.currency
                                  )
                                : 'Variable / Coordinator Confirmed'}
                              {activeForm.paymentConfig.refundable && (
                                <span className="ml-2 font-semibold text-sky-800">
                                  · Refundable via University Fund
                                </span>
                              )}
                            </p>
                            {activeForm.paymentConfig.instructions && (
                              <p className="text-[11px] text-emerald-900/85 mt-0.5 leading-relaxed">
                                {activeForm.paymentConfig.instructions}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {getResponderVisibleFields(activeForm.fields).map((field) => {
                    const val = previewValues[field.id] ?? '';
                    const error = previewErrors[field.id];
                    const inputId = `preview-field-${field.id}`;
                    const fullWidth =
                      field.type === 'radio' ||
                      field.type === 'checkbox' ||
                      field.type === 'textarea' ||
                      field.type === 'datetime' ||
                      field.type === 'rating' ||
                      field.type === 'file' ||
                      field.type === 'location';
                    const isGroupInput =
                      field.type === 'radio' ||
                      field.type === 'checkbox' ||
                      field.type === 'rating';
                    return (
                      <div key={field.id} className={fullWidth ? 'sm:col-span-2' : ''}>
                        <label
                          htmlFor={isGroupInput ? undefined : inputId}
                          className="block text-xs font-semibold text-slate-700 mb-1.5"
                        >
                          {field.label || 'Field'}
                          {field.required && <span className="text-red-600 ml-0.5">*</span>}
                        </label>

                        <DynamicFormFieldInput
                          field={field}
                          inputId={inputId}
                          value={val}
                          error={error}
                          defaultVenue={activeForm.venue}
                          attachment={previewAttachments[field.id]}
                          optionStatuses={getFieldQuotaOptionStatuses(
                            activeForm,
                            field,
                            activeFormRecords
                          )}
                          onChange={(nextValue) => {
                            setPreviewValues((p) => ({ ...p, [field.id]: nextValue }));
                            setPreviewErrors((er) => ({ ...er, [field.id]: '' }));
                          }}
                          onAttachmentChange={(att) => {
                            setPreviewAttachments((prev) => {
                              const next = { ...prev };
                              if (att) {
                                next[field.id] = att;
                              } else {
                                delete next[field.id];
                              }
                              return next;
                            });
                          }}
                          onError={(msg) => onToast(msg, 'warning')}
                        />

                        {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
                      </div>
                    );
                  })}
                </div>

                {restrictedCreatorMode ? (
                  <div className="pt-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
                    Layout preview only. Copy the short link or QR code on the right to share this form with participants. Submitted responses are accessible only to the Main Admin.
                  </div>
                ) : (
                  <div className="pt-2 grid grid-cols-[auto_1fr] sm:flex sm:items-center sm:justify-end gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewValues({});
                        setPreviewErrors({});
                      }}
                      className="min-h-[46px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 active:scale-[0.98] transition-all"
                    >
                      Reset
                    </button>
                    <button
                      type="submit"
                      className="min-h-[46px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap shadow-xs"
                    >
                      <Send className="w-4 h-4 shrink-0" />
                      <span>Submit Candidate Entry</span>
                    </button>
                  </div>
                )}
              </form>

              {/* Share & QR Sidebar */}
              <div className="lg:col-span-4 rounded-xl bg-slate-50 border border-slate-200 p-5 flex flex-col items-center text-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <QrCode className="w-4 h-4 text-[var(--dept-accent)]" />
                    Live Form QR Code
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Share this link or QR code — submissions from any phone or browser appear live below automatically.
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
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="text-[11px] font-semibold text-slate-600">
                      {useShortLink
                        ? isShorteningLink
                          ? 'Shortening link…'
                          : 'Auto-Shortened Link'
                        : 'Full Form URL'}
                    </span>
                    <div className="inline-flex items-center rounded-lg bg-slate-200/75 p-0.5">
                      <button
                        type="button"
                        data-testid="toggle-short-url-btn"
                        onClick={() => setUseShortLink(true)}
                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold transition-colors ${
                          useShortLink
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Short
                      </button>
                      <button
                        type="button"
                        data-testid="toggle-full-url-btn"
                        onClick={() => setUseShortLink(false)}
                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold transition-colors ${
                          !useShortLink
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Full
                      </button>
                    </div>
                  </div>
                  <div
                    data-testid="active-share-url-display"
                    title={activeShareUrl}
                    className="rounded-lg bg-white border border-slate-200 px-3 py-2 text-[11px] font-mono-tabular text-slate-700 truncate"
                  >
                    {activeShareUrl}
                  </div>
                  <button
                    type="button"
                    data-testid="copy-qr-share-link-btn"
                    onClick={() => void handleCopyFormShareLink('qr-link')}
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-slate-200 hover:border-[var(--dept-accent)] text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5"
                  >
                    {copiedKey === 'qr-link' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedKey === 'qr-link'
                      ? 'Short Link Copied'
                      : useShortLink
                        ? 'Copy Short Shareable Link'
                        : 'Copy Full Shareable Link'}
                  </button>

                  {/* Fullscreen Projector QR Mode & Printable Poster Actions */}
                  <button
                    type="button"
                    data-testid="open-projector-qr-btn"
                    onClick={() => setProjectorOpen(true)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                    Projector QR Mode
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="download-qr-poster-png-btn"
                      disabled={posterExporting !== null}
                      onClick={() => void handleExportQrPoster('png')}
                      className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-[11.5px] font-semibold text-slate-700 inline-flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      {posterExporting === 'png' ? 'Saving…' : 'Poster PNG'}
                    </button>
                    <button
                      type="button"
                      data-testid="download-qr-poster-pdf-btn"
                      disabled={posterExporting !== null}
                      onClick={() => void handleExportQrPoster('pdf')}
                      className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-[11.5px] font-semibold text-slate-700 inline-flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      {posterExporting === 'pdf' ? 'Saving…' : 'Poster PDF'}
                    </button>
                  </div>
                  {isInstantCertificateClaimForm(activeForm) && (
                    <p className="text-[11px] font-semibold text-[var(--brand-text-on-soft)] pt-0.5">
                      Instant Seminar Certificate Mode Active · Auto PDF, PNG &amp; Email
                    </p>
                  )}
                </div>
              </div>
              </div>

              {/* Live Generated Form Records Feed (Hidden completely in restrictedCreatorMode) */}
              {!restrictedCreatorMode && (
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
                      Connected to Live Cloud Sync — mobile and online submissions stream here automatically.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                    {onSyncCloud && (
                      <button
                        type="button"
                        onClick={onSyncCloud}
                        disabled={isSyncingCloud}
                        className="min-h-[40px] sm:min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                        <span className="truncate">{isSyncingCloud ? 'Syncing…' : 'Sync Cloud'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenRecordsForForm(activeForm.id)}
                      className={`${
                        !onSyncCloud ? 'col-span-2 sm:col-span-1' : ''
                      } min-h-[40px] sm:min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap`}
                    >
                      <ClipboardList className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Open Full Sheet</span>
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
                                  <ParticipantFieldValue field={f} value={rec.data[f.id]} />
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
              )}
            </div>
          )}

          {/* Tab 2: Dedicated Complete Candidate Records Table for Active Form (Hidden in restrictedCreatorMode) */}
          {!restrictedCreatorMode && launchTab === 'responses' && (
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
                <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                  {onSyncCloud && (
                    <button
                      type="button"
                      onClick={onSyncCloud}
                      disabled={isSyncingCloud}
                      className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                      <span className="truncate">{isSyncingCloud ? 'Syncing…' : 'Sync Cloud'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenRecordsForForm(activeForm.id)}
                    className={`${
                      !onSyncCloud ? 'col-span-2 sm:col-span-1' : ''
                    } min-h-[42px] px-3.5 sm:px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all`}
                  >
                    <ClipboardList className="w-3.5 h-3.5 shrink-0" />
                    <span className="sm:hidden truncate">Open Records</span>
                    <span className="hidden sm:inline">Manage &amp; Export in Records</span>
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
                        <th className="px-3 py-3 font-semibold whitespace-nowrap">Payment</th>
                        <th className="px-3 py-3 font-semibold whitespace-nowrap">Submitted</th>
                        <th className="px-4 py-3 font-semibold text-right whitespace-nowrap">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeFormRecords.map((rec, idx) => {
                        const recPay = getEffectivePayment(rec);
                        const detPay = detectPaymentFromRecordData(rec, activeForm);
                        const payCurrency = detPay.currency || activeForm.paymentConfig?.currency || 'PKR';
                        const hasDetectedUnconfirmed =
                          recPay.status === 'Unpaid' && detPay.detected;
                        const suggestedFee = inferSuggestedFeeAmount(activeFormRecords, activeForm);
                        return (
                        <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-3 font-mono-tabular text-slate-500">{idx + 1}</td>
                          {activeForm.fields.map((f, colIdx) => (
                            <td
                              key={f.id}
                              className={`px-3 py-3 max-w-[220px] truncate ${
                                colIdx === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'
                              }`}
                            >
                              <ParticipantFieldValue field={f} value={rec.data[f.id]} />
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
                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold font-mono-tabular ${
                                  recPay.status === 'Refunded'
                                    ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                    : recPay.status === 'Paid'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                      : hasDetectedUnconfirmed
                                        ? 'bg-amber-50 text-amber-900 border border-amber-300'
                                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {recPay.status === 'Refunded'
                                  ? `Repaid · ${formatMoney(recPay.refundAmount ?? recPay.amountPaid, payCurrency)}`
                                  : recPay.status === 'Paid'
                                    ? `Paid · ${formatMoney(recPay.amountPaid, payCurrency)}`
                                    : hasDetectedUnconfirmed
                                      ? detPay.amount > 0
                                        ? `Detected · ${formatMoney(detPay.amount, payCurrency)}`
                                        : 'Detected Proof'
                                      : 'Unpaid'}
                              </span>
                              {!readOnly && recPay.status === 'Unpaid' && (hasDetectedUnconfirmed || suggestedFee > 0) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const resolved = resolveQuickPayParams(rec, activeForm, suggestedFee, 'Cash');
                                    const nextPay = markRecordPaid(rec.payment, {
                                      amountPaid: resolved.amountPaid,
                                      method: resolved.method,
                                      reference: resolved.reference,
                                    });
                                    onUpdateRecord({ ...rec, payment: nextPay, syncState: 'Synced' });
                                    onToast(
                                      `Confirmed payment: ${formatMoney(nextPay.amountPaid, payCurrency)}.`,
                                      'success'
                                    );
                                  }}
                                  className="min-h-[26px] px-2 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold whitespace-nowrap"
                                >
                                  {hasDetectedUnconfirmed ? 'Confirm' : 'Pay'}
                                </button>
                              )}
                              {!readOnly && recPay.status === 'Paid' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextPay = markRecordRefunded(rec.payment, {
                                      refundAmount: recPay.amountPaid,
                                      method: recPay.paymentMethod || 'EasyPaisa',
                                    });
                                    onUpdateRecord({ ...rec, payment: nextPay, syncState: 'Synced' });
                                    onToast(
                                      `Marked repaid: ${formatMoney(nextPay.refundAmount ?? nextPay.amountPaid, payCurrency)}.`,
                                      'success'
                                    );
                                  }}
                                  className="min-h-[26px] px-2 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold whitespace-nowrap"
                                >
                                  Repay
                                </button>
                              )}
                            </div>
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
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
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
                    placeholder="Enter form, event, or seminar title…"
                    onChange={(e) => onUpdateForm({ ...activeForm, title: e.target.value })}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 placeholder:text-slate-400"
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

              {/* Instant QR Seminar Certificate Claim Configuration & Timed Window Presets */}
              <SeminarClaimConfigPanel
                form={activeForm}
                settings={settings}
                allForms={forms}
                allRecords={records}
                readOnly={readOnly}
                onUpdateForm={onUpdateForm}
                onOpenCertificateStudio={() => setLaunchTab('certificates')}
                onOpenProjectorQr={() => setProjectorOpen(true)}
                onRequestCloseForm={() => {
                  setCloseMessageDraft(
                    activeForm.closedMessage?.trim() ||
                      'The seminar certificate claim window has been closed. Certificates can no longer be generated or emailed for this session.'
                  );
                  setCloseDialogOpen(true);
                }}
                onToast={onToast}
              />

              {/* Per-Department & Per-University First-Come-First-Served Seat Quotas */}
              <FormQuotaConfigPanel
                form={activeForm}
                records={activeFormRecords}
                readOnly={readOnly}
                hideUsageCounts={restrictedCreatorMode}
                onUpdateForm={onUpdateForm}
                onToast={onToast}
              />

              {/* Event Fee, Payment & University Refund (Pay / Repay) Settings */}
              {(() => {
                const payCfg = normalizeFormPaymentConfig(activeForm.paymentConfig);
                const updatePaymentConfig = (patch: Partial<typeof payCfg>) => {
                  onUpdateForm({
                    ...activeForm,
                    paymentConfig: {
                      ...payCfg,
                      ...patch,
                    },
                  });
                };
                const hasProofField = activeForm.fields.some(
                  (f) =>
                    f.type === 'file' &&
                    /payment|fee|receipt|slip|challan|proof|screenshot/i.test(f.label)
                );
                const handleAddProofField = () => {
                  if (readOnly || hasProofField) return;
                  const newField: FormField = {
                    id: `payment_proof_${Date.now().toString(36)}`,
                    label: 'Payment Receipt / Screenshot (Optional)',
                    type: 'file',
                    required: false,
                    placeholder: 'Upload EasyPaisa, JazzCash, or Bank transfer slip',
                  };
                  onUpdateForm({
                    ...activeForm,
                    fields: [...activeForm.fields, newField],
                  });
                  onToast('Added Payment Receipt Upload field to your form.', 'success');
                };
                return (
                  <div
                    data-testid="form-payment-config-card"
                    className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                          <Wallet className="w-4 h-4" />
                        </div>
                        <div>
                          <h3 className="text-sm font-bold text-slate-900">
                            Registration Fee &amp; Payment Collection
                          </h3>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Choose whether this event is Free or Paid. Manage Paid/Unpaid status in 1 tap inside Records.
                          </p>
                        </div>
                      </div>

                      <div
                        role="group"
                        aria-label="Event fee mode"
                        className="inline-grid grid-cols-2 p-1 rounded-xl bg-white border border-slate-200 shrink-0 self-start sm:self-center"
                      >
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => updatePaymentConfig({ enabled: false })}
                          className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                            !payCfg.enabled
                              ? 'bg-[var(--brand-primary)] text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Free Event
                        </button>
                        <button
                          type="button"
                          data-testid="form-payment-enabled-toggle"
                          disabled={readOnly}
                          onClick={() =>
                            updatePaymentConfig({
                              enabled: true,
                              amount: payCfg.amount > 0 ? payCfg.amount : 500,
                            })
                          }
                          className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                            payCfg.enabled
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Paid Event
                        </button>
                      </div>
                    </div>

                    {payCfg.enabled && (
                      <div className="space-y-3.5 pt-3 border-t border-slate-200/70">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="sm:col-span-2 space-y-2">
                            <label
                              htmlFor="form-fee-amount"
                              className="block text-xs font-semibold text-slate-700"
                            >
                              Fee per Participant ({payCfg.currency})
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                id="form-fee-amount"
                                data-testid="form-fee-amount-input"
                                type="number"
                                min={0}
                                step="any"
                                disabled={readOnly}
                                value={payCfg.amount || ''}
                                onChange={(e) =>
                                  updatePaymentConfig({ amount: sanitizeAmount(e.target.value) })
                                }
                                placeholder="e.g., 1000"
                                className="w-32 min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-mono-tabular font-bold text-slate-900"
                              />
                              <div className="flex flex-wrap items-center gap-1.5">
                                {[500, 1000, 1500, 2000, 3000].map((preset) => (
                                  <button
                                    key={preset}
                                    type="button"
                                    disabled={readOnly}
                                    onClick={() => updatePaymentConfig({ amount: preset })}
                                    className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-mono-tabular font-semibold transition-colors ${
                                      payCfg.amount === preset
                                        ? 'bg-emerald-50 border-emerald-500 text-emerald-900'
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                                    }`}
                                  >
                                    {preset.toLocaleString('en-US')}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="form-fee-currency"
                              className="block text-xs font-semibold text-slate-700 mb-2"
                            >
                              Currency
                            </label>
                            <select
                              id="form-fee-currency"
                              disabled={readOnly}
                              value={payCfg.currency}
                              onChange={(e) => updatePaymentConfig({ currency: e.target.value })}
                              className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-900"
                            >
                              {PAYMENT_CURRENCIES.map((cur) => (
                                <option key={cur} value={cur}>
                                  {cur}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="form-fee-instructions"
                            className="block text-xs font-semibold text-slate-700 mb-1"
                          >
                            Payment Account / Instructions (Shown on Registration Form)
                          </label>
                          <input
                            id="form-fee-instructions"
                            type="text"
                            disabled={readOnly}
                            value={payCfg.instructions || ''}
                            onChange={(e) => updatePaymentConfig({ instructions: e.target.value })}
                            placeholder="e.g., Pay via EasyPaisa / JazzCash (03XX-XXXXXXX) or Cash to Coordinator"
                            className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                          <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={readOnly}
                              checked={payCfg.refundable}
                              onChange={(e) => updatePaymentConfig({ refundable: e.target.checked })}
                              className="w-4 h-4 accent-sky-600 shrink-0"
                            />
                            <span className="text-xs font-medium text-slate-700">
                              Enable Refund / Repay Tracking (for university-funded trips)
                            </span>
                          </label>

                          {!readOnly && !hasProofField && (
                            <button
                              type="button"
                              onClick={handleAddProofField}
                              className="min-h-[36px] px-3 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Add Payment Slip Upload Field
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    Form Fields (<span className="tabular-nums">{activeForm.fields.length}</span>)
                  </h3>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => handleAddField()}
                    className="min-h-[42px] px-4 py-1.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white disabled:opacity-40 text-xs font-semibold inline-flex items-center gap-1.5 shadow-2xs active:scale-[0.98] transition-all"
                  >
                    <Plus className="w-4 h-4" />
                    Add Field
                  </button>
                </div>

                {activeForm.fields.map((field, index) => {
                  const typeMeta = FIELD_TYPES.find((ft) => ft.value === field.type);
                  const isOptionsType = isOptionBasedFieldType(field.type);
                  const currentOptions =
                    field.options && field.options.length > 0
                      ? field.options
                      : ['Option 1', 'Option 2'];
                  const showPlaceholderInput =
                    !isOptionsType &&
                    field.type !== 'date' &&
                    field.type !== 'time' &&
                    field.type !== 'datetime' &&
                    field.type !== 'rating' &&
                    field.type !== 'file';

                  const handleSetOptionValue = (optIdx: number, nextText: string) => {
                    const nextOpts = [...currentOptions];
                    nextOpts[optIdx] = nextText;
                    handleUpdateField(field.id, { options: nextOpts });
                  };

                  const handleAddOptionBlank = () => {
                    const nextOpts = [...currentOptions, `Option ${currentOptions.length + 1}`];
                    handleUpdateField(field.id, { options: nextOpts });
                  };

                  const handleRemoveOptionAt = (optIdx: number) => {
                    if (currentOptions.length <= 1) return;
                    const nextOpts = currentOptions.filter((_, idx) => idx !== optIdx);
                    handleUpdateField(field.id, { options: nextOpts });
                  };

                  const handleDecreaseLastOption = () => {
                    if (currentOptions.length <= 1) return;
                    handleUpdateField(field.id, {
                      options: currentOptions.slice(0, currentOptions.length - 1),
                    });
                  };

                  return (
                    <div
                      key={field.id}
                      data-testid={`schema-field-card-${index}`}
                      className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                        <div className="sm:col-span-5">
                          <input
                            type="text"
                            data-field-label-id={field.id}
                            value={field.label}
                            disabled={readOnly}
                            placeholder="Enter field label (e.g., Full Name, WhatsApp)…"
                            aria-label={`Field ${index + 1} label`}
                            onChange={(e) => handleUpdateField(field.id, { label: e.target.value })}
                            className="w-full min-h-[42px] rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900 placeholder:text-slate-400"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <select
                            value={field.type}
                            disabled={readOnly}
                            aria-label={`Field ${index + 1} type`}
                            onChange={(e) => {
                              const nextType = e.target.value as FieldType;
                              handleUpdateField(field.id, {
                                type: nextType,
                                options:
                                  isOptionBasedFieldType(nextType) &&
                                  (!field.options || field.options.length === 0)
                                    ? ['Option 1', 'Option 2']
                                    : field.options,
                              });
                            }}
                            className="w-full min-h-[42px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800"
                          >
                            {FIELD_TYPES.map((ft) => (
                              <option key={ft.value} value={ft.value}>
                                {ft.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="sm:col-span-4 flex items-center justify-between gap-2 pt-0.5 sm:pt-0">
                          <label className="min-h-[40px] inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={readOnly}
                              checked={field.required}
                              onChange={(e) =>
                                handleUpdateField(field.id, { required: e.target.checked })
                              }
                              className="w-4 h-4 accent-[var(--dept-accent)]"
                            />
                            Required
                          </label>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleMoveField(index, -1)}
                              disabled={readOnly || index === 0}
                              aria-label={`Move ${field.label} up`}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-30 active:scale-95 transition-all"
                            >
                              <ArrowUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveField(index, 1)}
                              disabled={readOnly || index === activeForm.fields.length - 1}
                              aria-label={`Move ${field.label} down`}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-30 active:scale-95 transition-all"
                            >
                              <ArrowDown className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => handleRemoveField(field.id)}
                              aria-label={`Delete ${field.label}`}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-red-200 bg-white text-red-600 hover:bg-red-50 disabled:opacity-30 active:scale-95 transition-all"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {typeMeta?.hint && (
                        <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand-primary)] shrink-0" />
                          <span>
                            <strong className="font-semibold text-slate-700">{typeMeta.label}:</strong>{' '}
                            {typeMeta.hint}
                          </span>
                        </p>
                      )}

                      {showPlaceholderInput && (
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                            Placeholder / Hint Text (optional)
                          </label>
                          <input
                            type="text"
                            disabled={readOnly}
                            value={field.placeholder || ''}
                            onChange={(e) =>
                              handleUpdateField(field.id, { placeholder: e.target.value })
                            }
                            placeholder={
                              field.type === 'phone'
                                ? 'e.g., +92 300 1234567'
                                : field.type === 'email'
                                  ? 'e.g., name@gmail.com'
                                  : `Placeholder hint for ${field.label || 'this field'}…`
                            }
                            className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-700 placeholder:text-slate-400"
                          />
                        </div>
                      )}

                      {isOptionsType && (
                        <div className="rounded-xl border border-slate-200/90 bg-white p-3 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                              {field.type === 'dropdown'
                                ? 'Dropdown Options'
                                : field.type === 'checkbox'
                                  ? 'Checkbox Options'
                                  : 'Multiple Choice Options'}{' '}
                              (<span className="font-mono-tabular">{currentOptions.length}</span>)
                            </span>

                            {/* Quick Option Count Stepper (- / +) */}
                            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 border border-slate-200/80">
                              <button
                                type="button"
                                disabled={readOnly || currentOptions.length <= 1}
                                onClick={handleDecreaseLastOption}
                                aria-label={`Decrease options for ${field.label}`}
                                title="Remove last option blank"
                                className="min-h-[32px] min-w-[32px] rounded-md bg-white hover:bg-slate-50 disabled:opacity-35 text-slate-700 flex items-center justify-center shadow-2xs"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="px-2 text-[11px] font-mono-tabular font-bold text-slate-700">
                                {currentOptions.length}
                              </span>
                              <button
                                type="button"
                                disabled={readOnly}
                                onClick={handleAddOptionBlank}
                                aria-label={`Increase options for ${field.label}`}
                                title="Add option blank"
                                className="min-h-[32px] min-w-[32px] rounded-md bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-35 text-white flex items-center justify-center shadow-2xs"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="space-y-2">
                            {currentOptions.map((opt, optIdx) => (
                              <div key={`${field.id}-opt-${optIdx}`} className="flex items-center gap-2">
                                <span className="w-6 h-6 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-mono-tabular font-semibold text-slate-500 flex items-center justify-center shrink-0">
                                  {field.type === 'dropdown' ? (
                                    `${optIdx + 1}`
                                  ) : field.type === 'checkbox' ? (
                                    <span className="w-3 h-3 rounded-[3px] border border-slate-400" />
                                  ) : (
                                    <span className="w-3 h-3 rounded-full border border-slate-400" />
                                  )}
                                </span>
                                <input
                                  type="text"
                                  disabled={readOnly}
                                  value={opt}
                                  aria-label={`${field.label || 'Field'} option ${optIdx + 1}`}
                                  placeholder={`Option ${optIdx + 1}`}
                                  onChange={(e) => handleSetOptionValue(optIdx, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleAddOptionBlank();
                                    }
                                  }}
                                  className="flex-1 min-w-0 min-h-[40px] rounded-lg border border-slate-200 bg-slate-50/40 focus:bg-white px-3 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)]"
                                />
                                <button
                                  type="button"
                                  disabled={readOnly || currentOptions.length <= 1}
                                  onClick={() => handleRemoveOptionAt(optIdx)}
                                  aria-label={`Remove option ${optIdx + 1}`}
                                  className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 bg-white text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50 disabled:opacity-30 flex items-center justify-center shrink-0 transition-colors"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={handleAddOptionBlank}
                            data-testid={`add-option-btn-${index}`}
                            className="w-full sm:w-auto min-h-[38px] px-3.5 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/60 hover:bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            Add Option
                          </button>
                        </div>
                      )}
                      {!readOnly && (
                        <div className="pt-2 border-t border-slate-200/70 flex justify-end">
                          <button
                            type="button"
                            data-testid={`insert-field-after-${index}`}
                            onClick={() => handleAddField(index)}
                            aria-label={`Add new field below ${field.label || `Field ${index + 1}`}`}
                            className="w-full sm:w-auto min-h-[38px] px-3.5 rounded-xl border border-dashed border-[var(--brand-border)] bg-white hover:bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all"
                          >
                            <Plus className="w-3.5 h-3.5 shrink-0" />
                            <span>Add Field Below</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {!readOnly && (
                  <button
                    type="button"
                    data-testid="add-field-bottom-btn"
                    onClick={() => handleAddField()}
                    className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs active:scale-[0.99] transition-all"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Add New Field</span>
                  </button>
                )}
              </div>

              {!restrictedCreatorMode && (
                <div className="pt-4 border-t border-slate-100 flex justify-end">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setConfirmDeleteOpen(true)}
                    className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl border border-red-200 bg-red-50/40 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-40 inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all"
                  >
                    <Trash2 className="w-4 h-4" />
                    Delete This Form
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tab 4: Automated Certificate Studio (Hidden in restrictedCreatorMode) */}
          {!restrictedCreatorMode && launchTab === 'certificates' && (
            <CertificateStudio
              key={activeForm.id}
              form={activeForm}
              records={records}
              settings={settings}
              readOnly={readOnly}
              onUpdateConfig={(certificateConfig, targetFormId) => {
                const resolvedId = targetFormId || activeForm.id;
                const targetForm = forms.find((f) => f.id === resolvedId) || activeForm;
                if (targetForm.id !== resolvedId) return;
                onUpdateForm({ ...targetForm, certificateConfig });
              }}
              onPersistCertificateOnline={onPersistCertificateOnline}
              onUpdateRecord={onUpdateRecord}
              onToast={onToast}
            />
          )}
        </section>
      ) : (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
          <p className="text-sm font-semibold text-slate-800">No forms available</p>
          <p className="text-xs text-slate-500 mt-1">
            Click Create Blank Form above to build and publish a live online form.
          </p>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={deleteSummary.title}
        description={deleteSummary.description}
        details={deleteSummary.details}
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

      {activeForm && (
        <QrProjectorModal
          open={projectorOpen}
          form={activeForm}
          settings={settings}
          shareUrl={activeShareUrl}
          claimedCount={activeFormRecords.length}
          readOnly={readOnly}
          onUpdateForm={onUpdateForm}
          onClose={() => setProjectorOpen(false)}
          onToast={onToast}
        />
      )}

      {closeDialogOpen && activeForm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="close-form-dialog-title"
          data-testid="close-form-modal"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="h-1.5 bg-rose-600" />
            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="close-form-dialog-title"
                      className="font-display text-base font-bold text-slate-900"
                    >
                      {activeForm.status === 'Closed'
                        ? 'Update Closed Form Notice'
                        : 'Close Form to New Responses'}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Responders opening &ldquo;{activeForm.title}&rdquo; will be blocked from
                      submitting and shown this popup notice immediately.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Cancel closing form"
                  onClick={() => setCloseDialogOpen(false)}
                  className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Quick Notice Presets
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {CLOSED_FORM_MESSAGE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setCloseMessageDraft(preset.message)}
                      className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="close-form-message-input"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Message Shown to Responders
                </label>
                <textarea
                  id="close-form-message-input"
                  data-testid="close-form-message-textarea"
                  rows={3}
                  maxLength={400}
                  value={closeMessageDraft}
                  onChange={(e) => setCloseMessageDraft(e.target.value)}
                  placeholder="This form is now closed and is no longer accepting responses."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] resize-none"
                />
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Shown in the responder popup and on the closed form screen.</span>
                  <span className="font-mono-tabular">{closeMessageDraft.length}/400</span>
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setCloseDialogOpen(false)}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="confirm-close-form-btn"
                  onClick={() => {
                    const trimmed = closeMessageDraft.trim();
                    onUpdateForm({
                      ...activeForm,
                      status: 'Closed',
                      closedMessage: trimmed || CLOSED_FORM_MESSAGE_PRESETS[0].message,
                    });
                    setCloseDialogOpen(false);
                    onToast(
                      activeForm.status === 'Closed'
                        ? `Updated closed notice for "${activeForm.title}".`
                        : `"${activeForm.title}" is now closed. Responders can no longer submit.`,
                      'info'
                    );
                  }}
                  className="min-h-[42px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  {activeForm.status === 'Closed' ? 'Save Closed Notice' : 'Close Form Now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

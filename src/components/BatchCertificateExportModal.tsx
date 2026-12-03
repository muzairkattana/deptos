import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  CheckSquare,
  FileArchive,
  FileText,
  Loader2,
  ShieldCheck,
  Square,
  Users,
  X,
} from 'lucide-react';
import type {
  CertificateFieldKey,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import {
  type BatchCertificateScope,
  type BatchCertificateStyleMode,
  downloadBatchCertificatesPdfZip,
  resolveBatchCertificateExportPlan,
} from '../utils/certificateEngine';
import {
  type VerificationBadgeZipFormat,
  downloadBatchVerificationBadgesZip,
  resolveBatchVerificationBadgesPlan,
} from '../services/exports';

export type BatchExportDocumentType = 'certificates' | 'badges';

interface BatchCertificateExportModalProps {
  open: boolean;
  forms: DeptForm[];
  records: FormRecord[];
  initialFormId: string;
  initialDocumentType?: BatchExportDocumentType;
  preselectedRecordIds: string[];
  settings: DeptSettings;
  onClose: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const CERTIFICATE_FIELD_OPTIONS: ReadonlyArray<{
  key: CertificateFieldKey;
  label: string;
  hint: string;
}> = [
  { key: 'participantName', label: 'Candidate Name', hint: 'Auto-sized & centered' },
  { key: 'regNo', label: 'Registration / Roll No', hint: 'Below candidate name' },
  { key: 'eventTitle', label: 'Event / Form Title', hint: 'Overlay form heading' },
  { key: 'dateIssued', label: 'Date Issued', hint: 'Today’s issuance date' },
  { key: 'certificateId', label: 'Certificate ID', hint: 'Unique verification ID' },
];

export const BatchCertificateExportModal: React.FC<BatchCertificateExportModalProps> = ({
  open,
  forms,
  records,
  initialFormId,
  initialDocumentType = 'certificates',
  preselectedRecordIds,
  settings,
  onClose,
  onToast,
}) => {
  const [documentType, setDocumentType] = useState<BatchExportDocumentType>(initialDocumentType);
  const [badgeFormat, setBadgeFormat] = useState<VerificationBadgeZipFormat>('both');
  const [targetFormId, setTargetFormId] = useState(initialFormId);
  const [scope, setScope] = useState<BatchCertificateScope>('all');
  const [styleMode, setStyleMode] = useState<BatchCertificateStyleMode>('nameOnly');
  const [customFields, setCustomFields] = useState<CertificateFieldKey[]>([
    'participantName',
  ]);
  const [checkedRecordIds, setCheckedRecordIds] = useState<string[]>([]);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [lastExportResult, setLastExportResult] = useState<{
    fileName: string;
    count: number;
    documentType: BatchExportDocumentType;
  } | null>(null);

  const targetForm = useMemo(
    () => forms.find((f) => f.id === targetFormId) || forms[0] || null,
    [forms, targetFormId]
  );

  const formRecords = useMemo(
    () => (targetForm ? records.filter((r) => r.formId === targetForm.id) : []),
    [records, targetForm]
  );

  const verifiedCount = useMemo(
    () => formRecords.filter((r) => r.status === 'Verified').length,
    [formRecords]
  );

  const preselectedForForm = useMemo(() => {
    const idSet = new Set(formRecords.map((r) => r.id));
    return preselectedRecordIds.filter((id) => idSet.has(id));
  }, [formRecords, preselectedRecordIds]);

  // Reset modal state whenever opened
  useEffect(() => {
    if (!open) return;
    setDocumentType(initialDocumentType);
    setBadgeFormat('both');
    const resolvedFormId =
      forms.find((f) => f.id === initialFormId)?.id || forms[0]?.id || '';
    setTargetFormId(resolvedFormId);
    const matchingFormRecords = records.filter((r) => r.formId === resolvedFormId);
    const matchingPreselected = preselectedRecordIds.filter((id) =>
      matchingFormRecords.some((r) => r.id === id)
    );
    const nextScope: BatchCertificateScope =
      matchingPreselected.length > 0 ? 'selected' : 'all';
    setScope(nextScope);
    setCheckedRecordIds(
      nextScope === 'selected'
        ? matchingPreselected
        : matchingFormRecords.map((r) => r.id)
    );
    setStyleMode('nameOnly');
    setCustomFields(['participantName']);
    setProgress(null);
    setLastExportResult(null);
  }, [open, initialFormId, initialDocumentType, forms, records, preselectedRecordIds]);

  const applyScopeSelection = (
    nextScope: BatchCertificateScope,
    sourceRecords: FormRecord[] = formRecords
  ) => {
    setScope(nextScope);
    setLastExportResult(null);
    if (nextScope === 'verified') {
      setCheckedRecordIds(
        sourceRecords.filter((r) => r.status === 'Verified').map((r) => r.id)
      );
    } else if (nextScope === 'selected') {
      const idSet = new Set(sourceRecords.map((r) => r.id));
      const validPre = preselectedRecordIds.filter((id) => idSet.has(id));
      setCheckedRecordIds(
        validPre.length > 0 ? validPre : sourceRecords.map((r) => r.id)
      );
    } else {
      setCheckedRecordIds(sourceRecords.map((r) => r.id));
    }
  };

  const handleChangeForm = (newFormId: string) => {
    setTargetFormId(newFormId);
    const nextFormRecords = records.filter((r) => r.formId === newFormId);
    setScope('all');
    setCheckedRecordIds(nextFormRecords.map((r) => r.id));
    setLastExportResult(null);
  };

  const toggleCustomField = (key: CertificateFieldKey) => {
    setCustomFields((prev) => {
      if (prev.includes(key)) {
        // Always keep at least one field enabled
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== key);
      }
      return [...prev, key];
    });
  };

  const toggleRecordCheck = (recordId: string) => {
    setCheckedRecordIds((prev) =>
      prev.includes(recordId)
        ? prev.filter((id) => id !== recordId)
        : [...prev, recordId]
    );
    setLastExportResult(null);
  };

  const previewPlan = useMemo(() => {
    if (!targetForm) return null;
    return resolveBatchCertificateExportPlan({
      form: targetForm,
      records: formRecords,
      settings,
      scope: 'all',
      styleMode,
      customFieldKeys: customFields,
    });
  }, [targetForm, formRecords, settings, styleMode, customFields]);

  const checkedSet = useMemo(() => new Set(checkedRecordIds), [checkedRecordIds]);

  const selectedPlan = useMemo(() => {
    if (!targetForm) return null;
    return resolveBatchCertificateExportPlan({
      form: targetForm,
      records: formRecords,
      settings,
      scope: 'selected',
      selectedRecordIds: checkedRecordIds,
      styleMode,
      customFieldKeys: customFields,
    });
  }, [targetForm, formRecords, settings, checkedRecordIds, styleMode, customFields]);

  const selectedBadgePlan = useMemo(() => {
    if (!targetForm) return null;
    const targetRecords = formRecords.filter((r) => checkedSet.has(r.id));
    return resolveBatchVerificationBadgesPlan(targetForm, targetRecords, badgeFormat);
  }, [targetForm, formRecords, checkedSet, badgeFormat]);

  const previewBadgeMap = useMemo(() => {
    if (!targetForm) return new Map<string, { pngFileName: string; pdfFileName: string }>();
    const full = resolveBatchVerificationBadgesPlan(targetForm, formRecords, badgeFormat);
    return new Map(
      full.entries.map((e) => [
        e.record.id,
        { pngFileName: e.pngFileName, pdfFileName: e.pdfFileName },
      ])
    );
  }, [targetForm, formRecords, badgeFormat]);

  const handleStartBatchExport = async () => {
    if (!targetForm || !selectedPlan || selectedPlan.targetRecords.length === 0) {
      onToast('Select at least one participant record to export.', 'warning');
      return;
    }

    setIsExporting(true);
    setLastExportResult(null);
    setProgress({
      completed: 0,
      total: selectedPlan.targetRecords.length,
      currentName: selectedPlan.entries[0]?.participantName || 'Starting…',
    });

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;

      if (documentType === 'badges') {
        const result = await downloadBatchVerificationBadgesZip({
          form: targetForm,
          records: selectedPlan.targetRecords,
          settings,
          format: badgeFormat,
          origin,
          onProgress: (completed, total, currentName) => {
            setProgress({ completed, total, currentName });
          },
        });
        setLastExportResult({
          fileName: result.fileName,
          count: result.count,
          documentType: 'badges',
        });
        onToast(
          `Batch exported ${result.count} participant verification badge(s) in ${result.fileName}`,
          'success'
        );
      } else {
        const result = await downloadBatchCertificatesPdfZip({
          form: targetForm,
          records: selectedPlan.targetRecords,
          settings,
          styleMode,
          customFieldKeys: customFields,
          origin,
          onProgress: (completed, total, currentName) => {
            setProgress({ completed, total, currentName });
          },
        });
        setLastExportResult({
          fileName: result.fileName,
          count: result.count,
          documentType: 'certificates',
        });
        onToast(
          `Batch exported ${result.count} PDF certificate(s) in ${result.fileName}`,
          'success'
        );
      }
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Batch ZIP export failed.',
        'error'
      );
    } finally {
      setIsExporting(false);
    }
  };

  if (!open) return null;

  const selectedCount = selectedPlan?.entries.length ?? 0;
  const progressPct =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-cert-export-title"
      data-testid="batch-cert-export-modal"
    >
      <div className="w-full sm:max-w-2xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-luminous-banner px-5 sm:px-6 py-4 border-b border-sky-200/80 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl text-white flex items-center justify-center shrink-0 shadow-xs ${
                documentType === 'badges' ? 'bg-emerald-700' : 'bg-[var(--brand-primary)]'
              }`}
            >
              {documentType === 'badges' ? (
                <ShieldCheck className="w-5 h-5" />
              ) : (
                <FileArchive className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="batch-cert-export-title"
                className="font-display text-base sm:text-lg font-bold text-slate-900 truncate"
              >
                {documentType === 'badges'
                  ? 'Batch Export Verification Badges (ZIP)'
                  : 'Batch Export Certificate PDFs (ZIP)'}
              </h2>
              <p className="text-xs text-slate-600 truncate">
                {documentType === 'badges'
                  ? 'Bundle official participant QR Verification Badges (PNG & PDF) into one ZIP archive'
                  : 'Bundle individual A4 PDF certificates for selected participants into one ZIP archive'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            aria-label="Close batch export dialog"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-white/80 disabled:opacity-40 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Document Type Switcher: Certificates ZIP vs Verification Badges ZIP */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200/70">
            <button
              type="button"
              data-testid="batch-export-mode-certificates"
              disabled={isExporting}
              onClick={() => {
                setDocumentType('certificates');
                setLastExportResult(null);
              }}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                documentType === 'certificates'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Certificates (ZIP)
            </button>
            <button
              type="button"
              data-testid="batch-export-mode-badges"
              disabled={isExporting}
              onClick={() => {
                setDocumentType('badges');
                setLastExportResult(null);
              }}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                documentType === 'badges'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              Verification Badges (ZIP)
            </button>
          </div>

          {/* Step 1: Target Form */}
          <div className="space-y-1.5">
            <label
              htmlFor="batch-export-form-select"
              className="block text-xs font-bold text-slate-700"
            >
              1. Target Form
            </label>
            <select
              id="batch-export-form-select"
              data-testid="batch-export-form-select"
              disabled={isExporting || forms.length === 0}
              value={targetForm?.id || ''}
              onChange={(e) => handleChangeForm(e.target.value)}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20 focus:border-[var(--brand-primary)]"
            >
              {forms.map((f) => {
                const count = records.filter((r) => r.formId === f.id).length;
                return (
                  <option key={f.id} value={f.id}>
                    {f.title} ({count} participant{count === 1 ? '' : 's'})
                  </option>
                );
              })}
            </select>
            {targetForm && documentType === 'certificates' && (
              <p className="text-[11px] text-slate-500">
                Template:{' '}
                {targetForm.certificateConfig?.templateDataUrl ? (
                  <span className="font-semibold text-emerald-700">
                    {targetForm.certificateConfig.templateFileName || 'Uploaded Custom Certificate'}
                  </span>
                ) : (
                  <span className="font-semibold text-amber-700">
                    No certificate uploaded yet — open Forms → Certificates to upload one first
                  </span>
                )}
              </p>
            )}
          </div>

          {/* Step 2: Participant Scope */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-700">2. Participant Scope</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => applyScopeSelection('all')}
                className={`p-3 rounded-xl border text-left transition-all ${
                  scope === 'all'
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-slate-900 shadow-2xs'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold">All Participants</span>
                  <span className="font-mono-tabular text-xs font-bold text-[var(--brand-primary)]">
                    {formRecords.length}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Every record in this form
                </p>
              </button>

              <button
                type="button"
                disabled={isExporting || preselectedForForm.length === 0}
                onClick={() => applyScopeSelection('selected')}
                className={`p-3 rounded-xl border text-left transition-all disabled:opacity-45 ${
                  scope === 'selected'
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-slate-900 shadow-2xs'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold">Selected Rows</span>
                  <span className="font-mono-tabular text-xs font-bold text-[var(--brand-primary)]">
                    {preselectedForForm.length}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Checked in table view
                </p>
              </button>

              <button
                type="button"
                disabled={isExporting || verifiedCount === 0}
                onClick={() => applyScopeSelection('verified')}
                className={`p-3 rounded-xl border text-left transition-all disabled:opacity-45 ${
                  scope === 'verified'
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-slate-900 shadow-2xs'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold">Verified Only</span>
                  <span className="font-mono-tabular text-xs font-bold text-emerald-700">
                    {verifiedCount}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Approved participants
                </p>
              </button>
            </div>
          </div>

          {/* Step 3: Format / Content Selection */}
          {documentType === 'badges' ? (
            <div className="space-y-2.5">
              <p className="text-xs font-bold text-slate-700">3. Verification Badge Format</p>
              <div className="inline-flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100">
                {(
                  [
                    { id: 'both', label: 'PNG + PDF (Both)' },
                    { id: 'png', label: 'PNG Badges Only' },
                    { id: 'pdf', label: 'PDF Passes Only' },
                  ] as const
                ).map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setBadgeFormat(fmt.id)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-all ${
                      badgeFormat === fmt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                Each participant receives their official branded QR verification badge with live scannable check-in code.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs font-bold text-slate-700">3. Certificate Content</p>
              <div className="inline-flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100">
                {(
                  [
                    { id: 'nameOnly', label: 'Name Only (Blank Template)' },
                    { id: 'configured', label: 'Form Studio Layout' },
                    { id: 'custom', label: 'Custom Fields' },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setStyleMode(preset.id)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-all ${
                      styleMode === preset.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {styleMode === 'custom' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {CERTIFICATE_FIELD_OPTIONS.map((opt) => {
                    const active = customFields.includes(opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={isExporting}
                        onClick={() => toggleCustomField(opt.key)}
                        aria-pressed={active}
                        className={`px-3 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                          active
                            ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-slate-900'
                            : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-600'
                        }`}
                      >
                        {active ? (
                          <CheckSquare className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate">{opt.label}</p>
                          <p className="text-[11px] text-slate-500 truncate">{opt.hint}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Step 4: Participant Checklist */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-700 inline-flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                4. Selected {documentType === 'badges' ? 'Verification Badges' : 'Certificates'} (
                {selectedCount} of {formRecords.length})
              </p>
              {formRecords.length > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setCheckedRecordIds(formRecords.map((r) => r.id))}
                    className="font-semibold text-[var(--brand-primary)] hover:underline disabled:opacity-40"
                  >
                    Select All
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setCheckedRecordIds([])}
                    className="font-semibold text-slate-500 hover:text-slate-900 hover:underline disabled:opacity-40"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>

            {!previewPlan || previewPlan.entries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center text-xs text-slate-500">
                No participant records exist for this form yet. Add or pull submissions first.
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-48 overflow-y-auto bg-white">
                {previewPlan.entries.map((entry) => {
                  const isChecked = checkedSet.has(entry.record.id);
                  return (
                    <label
                      key={entry.record.id}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-slate-50/80 transition-colors ${
                        isChecked ? 'bg-white' : 'bg-slate-50/40 opacity-75'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          disabled={isExporting}
                          checked={isChecked}
                          onChange={() => toggleRecordCheck(entry.record.id)}
                          aria-label={`Include certificate for ${entry.participantName}`}
                          className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 truncate">
                            {entry.participantName}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
                            {documentType === 'badges'
                              ? badgeFormat === 'pdf'
                                ? previewBadgeMap.get(entry.record.id)?.pdfFileName || entry.pdfFileName
                                : previewBadgeMap.get(entry.record.id)?.pngFileName || entry.pdfFileName
                              : entry.pdfFileName}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 ${
                          entry.record.status === 'Verified'
                            ? 'text-emerald-700'
                            : entry.record.status === 'Flagged'
                              ? 'text-red-600'
                              : 'text-amber-700'
                        }`}
                      >
                        {documentType === 'badges' ? (
                          <ShieldCheck className="w-3 h-3" />
                        ) : (
                          <FileText className="w-3 h-3" />
                        )}
                        {documentType === 'badges'
                          ? badgeFormat === 'both'
                            ? 'PNG+PDF'
                            : badgeFormat.toUpperCase()
                          : 'PDF'}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Live Progress Bar */}
          {isExporting && progress && (
            <div
              data-testid="batch-export-progress"
              className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--brand-primary)] shrink-0" />
                  <span className="truncate">
                    Generating {documentType === 'badges' ? 'Badge' : 'PDF'}{' '}
                    {Math.min(progress.completed + 1, progress.total)} of{' '}
                    {progress.total}: {progress.currentName}
                  </span>
                </span>
                <span className="font-mono-tabular text-[var(--brand-primary)] shrink-0 ml-2">
                  {progressPct}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-white overflow-hidden border border-sky-200/80">
                <div
                  className="h-full bg-[var(--brand-primary)] transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Success Banner */}
          {!isExporting && lastExportResult && (
            <div
              data-testid="batch-export-success"
              className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 flex items-start gap-2.5 text-xs text-emerald-900"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-bold">
                  ZIP Archive Ready ({lastExportResult.count}{' '}
                  {lastExportResult.documentType === 'badges'
                    ? `verification badge${lastExportResult.count === 1 ? '' : 's'}`
                    : `PDF certificate${lastExportResult.count === 1 ? '' : 's'}`}
                  )
                </p>
                <p className="text-[11px] font-mono-tabular text-emerald-800 truncate mt-0.5">
                  {lastExportResult.fileName}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-4 border-t border-slate-100 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-500 inline-flex items-center gap-1.5 min-w-0">
            {documentType === 'badges' ? (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            ) : (
              <Award className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
            )}
            <span className="truncate font-mono-tabular">
              {documentType === 'badges'
                ? selectedBadgePlan?.archiveFileName || 'verification_badges.zip'
                : selectedPlan?.archiveFileName || 'certificates_pdf.zip'}
            </span>
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              disabled={isExporting}
              onClick={onClose}
              className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-xs font-semibold text-slate-700"
            >
              Close
            </button>
            <button
              type="button"
              data-testid="batch-export-download-zip-btn"
              disabled={
                isExporting ||
                selectedCount === 0 ||
                (documentType === 'certificates' && !targetForm?.certificateConfig?.templateDataUrl)
              }
              onClick={handleStartBatchExport}
              className={`min-h-[40px] px-4 rounded-xl disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors ${
                documentType === 'badges'
                  ? 'bg-emerald-700 hover:bg-emerald-800'
                  : 'bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)]'
              }`}
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Packaging ZIP…
                </>
              ) : (
                <>
                  <FileArchive className="w-4 h-4" />
                  {documentType === 'badges'
                    ? `Download Badges ZIP (${selectedCount})`
                    : `Download ZIP (${selectedCount} PDF${selectedCount === 1 ? '' : 's'})`}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Award,
  Download,
  Eye,
  FileText,
  Mail,
  Move,
  Pipette,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import type {
  CertificateConfig,
  CertificateFieldKey,
  CertificateFieldLayout,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import {
  BUILT_IN_CERTIFICATE_THEMES,
  CERTIFICATE_SUBTITLE_PRESETS,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  createDefaultCertificateConfig,
  createDefaultCertificateFields,
  downloadAllCertificatesPdf,
  downloadAllCertificatesZip,
  downloadCertificatePdf,
  downloadCertificatePng,
  extractCertificatePrimaryTextColor,
  normalizeCertificateConfig,
  renderCertificateToCanvas,
} from '../utils/certificateEngine';
import { compressImageFileToDataUrl } from '../utils/mobileFileShare';
import { downloadBatchVerificationBadgesZip } from '../services/exports';

interface CertificateStudioProps {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  readOnly?: boolean;
  onUpdateConfig: (config: CertificateConfig) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const FONT_OPTIONS: Array<{ value: CertificateFieldLayout['fontFamily']; label: string }> = [
  { value: '"Cormorant Garamond", Georgia, serif', label: 'Aristocratic Diploma (Cormorant)' },
  { value: '"Cinzel", Georgia, serif', label: 'Engraved Capitals (Cinzel)' },
  { value: 'Georgia, serif', label: 'Classic Serif (Georgia)' },
  { value: '"Plus Jakarta Sans", sans-serif', label: 'Modern Geometric (Jakarta)' },
  { value: '"DM Sans", sans-serif', label: 'Clean Sans (DM Sans)' },
  { value: '"JetBrains Mono", monospace', label: 'Monospace ID (JetBrains)' },
];

const LONG_NAME_SAMPLE = 'Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi';

export const CertificateStudio: React.FC<CertificateStudioProps> = ({
  form,
  records,
  settings,
  readOnly = false,
  onUpdateConfig,
  onToast,
}) => {
  const config = useMemo<CertificateConfig>(
    () =>
      normalizeCertificateConfig(
        form.certificateConfig || createDefaultCertificateConfig(form, settings)
      ),
    [form, settings]
  );

  const [selectedKey, setSelectedKey] = useState<CertificateFieldKey>('participantName');
  const [showGuides, setShowGuides] = useState(true);
  const [testLongName, setTestLongName] = useState(false);
  const [fittedFontSizes, setFittedFontSizes] = useState<Record<string, number>>({});
  const [appliedInkColor, setAppliedInkColor] = useState<string>(
    config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR
  );
  const [isDragging, setIsDragging] = useState(false);
  const [downloading, setDownloading] = useState<'png' | 'pdf' | null>(null);
  const [detectingColor, setDetectingColor] = useState(false);
  const [bulkScope, setBulkScope] = useState<'all' | 'verified'>('all');
  const [bulkNameOnly, setBulkNameOnly] = useState(true);
  const [bulkExporting, setBulkExporting] = useState<'pdf' | 'zip' | 'badges-zip' | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{
    completed: number;
    total: number;
    currentName: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const formRecords = useMemo(
    () => records.filter((r) => r.formId === form.id),
    [records, form.id]
  );
  const verifiedFormRecords = useMemo(
    () => formRecords.filter((r) => r.status === 'Verified'),
    [formRecords]
  );
  const bulkTargetRecords = bulkScope === 'verified' ? verifiedFormRecords : formRecords;

  const sampleRecord = useMemo<FormRecord>(() => {
    const existing = records.find((r) => r.formId === form.id);
    if (existing) return existing;
    return {
      id: 'preview-sample',
      formId: form.id,
      submittedAt: new Date().toISOString(),
      status: 'Verified',
      syncState: 'Local Only',
      data: {
        [config.nameFieldId]: 'Elena Vance',
        [config.regFieldId]: 'REG-2026-042',
        [config.emailFieldId]: 'candidate@organization.edu',
      },
    };
  }, [records, form.id, config.nameFieldId, config.regFieldId, config.emailFieldId]);

  const activeField =
    config.fields.find((f) => f.key === selectedKey) || config.fields[0];

  const updateField = (key: CertificateFieldKey, patch: Partial<CertificateFieldLayout>) => {
    if (readOnly) return;
    const isManualColorOverride = key === 'participantName' && patch.color !== undefined;
    onUpdateConfig({
      ...config,
      autoMatchTextColor: isManualColorOverride ? false : config.autoMatchTextColor,
      fields: config.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)),
    });
  };

  // Re-render live interactive canvas whenever template, layout, branding, or long-name toggle changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    renderCertificateToCanvas(canvas, {
      form,
      record: sampleRecord,
      settings,
      config,
      origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      showBoundingGuides: showGuides,
      overrideValues: testLongName ? { participantName: LONG_NAME_SAMPLE } : undefined,
    })
      .then((res) => {
        if (active) {
          setFittedFontSizes(res.fittedFontSizes);
          setAppliedInkColor(res.appliedPrimaryTextColor);
        }
      })
      .catch(() => {
        // Ignore transient canvas errors
      });
    return () => {
      active = false;
    };
  }, [form, sampleRecord, settings, config, showGuides, testLongName]);

  const handleUploadTemplate = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || readOnly) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, {
        maxDim: 1600,
        preserveAlpha: file.type === 'image/png',
        quality: 0.88,
      });
      if (dataUrl) {
        const primaryInk = await extractCertificatePrimaryTextColor(
          dataUrl,
          DEFAULT_CERT_PRIMARY_TEXT_COLOR
        );
        const nextFields = config.fields.map((f) =>
          f.key === 'participantName'
            ? { ...f, enabled: true, color: primaryInk }
            : f
        );
        onUpdateConfig({
          ...config,
          templateDataUrl: dataUrl,
          enabled: true,
          autoMatchTextColor: true,
          detectedPrimaryTextColor: primaryInk,
          fields: nextFields,
        });
        onToast(
          `Template saved & matched candidate name color to certificate text (${primaryInk}).`,
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to upload certificate template.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleAutoDetectInkColor = async () => {
    if (readOnly) return;
    setDetectingColor(true);
    try {
      const primaryInk = config.templateDataUrl
        ? await extractCertificatePrimaryTextColor(
            config.templateDataUrl,
            DEFAULT_CERT_PRIMARY_TEXT_COLOR
          )
        : DEFAULT_CERT_PRIMARY_TEXT_COLOR;
      onUpdateConfig({
        ...config,
        autoMatchTextColor: true,
        detectedPrimaryTextColor: primaryInk,
        fields: config.fields.map((f) =>
          f.key === 'participantName' ? { ...f, color: primaryInk } : f
        ),
      });
      onToast(`Candidate name matched to certificate primary text color (${primaryInk}).`, 'success');
    } finally {
      setDetectingColor(false);
    }
  };

  const handleApplyNameOnlyCleanMode = () => {
    if (readOnly) return;
    const primaryInk = config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;
    onUpdateConfig({
      ...config,
      autoMatchTextColor: true,
      detectedPrimaryTextColor: primaryInk,
      fields: createDefaultCertificateFields(primaryInk),
    });
    setSelectedKey('participantName');
    onToast('Applied clean Candidate-Name-Only layout with auto-matched primary text color.', 'success');
  };

  const positionSelectedFromPointer = (clientX: number, clientY: number) => {
    if (readOnly || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(
      5,
      Math.min(95, Math.round(((clientX - rect.left) / rect.width) * 1000) / 10)
    );
    const yPct = Math.max(
      5,
      Math.min(95, Math.round(((clientY - rect.top) / rect.height) * 1000) / 10)
    );
    updateField(selectedKey, { x: xPct, y: yPct });
  };

  const handleDownloadSample = async (format: 'png' | 'pdf') => {
    setDownloading(format);
    try {
      const input = {
        form,
        record: sampleRecord,
        settings,
        config,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        overrideValues: testLongName ? { participantName: LONG_NAME_SAMPLE } : undefined,
      };
      const fileName =
        format === 'pdf'
          ? await downloadCertificatePdf(input)
          : await downloadCertificatePng(input);
      onToast(`Downloaded sample certificate: ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to export sample certificate.', 'error');
    } finally {
      setDownloading(null);
    }
  };

  const handleBulkExportAll = async (format: 'pdf' | 'zip' | 'badges-zip') => {
    if (bulkTargetRecords.length === 0) {
      onToast(
        bulkScope === 'verified'
          ? 'No verified participants found for this form yet.'
          : 'No participant records found for this form yet.',
        'warning'
      );
      return;
    }

    setBulkExporting(format);
    setBulkProgress({ completed: 0, total: bulkTargetRecords.length, currentName: '' });
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const onProgress = (completed: number, total: number, currentName: string) => {
        setBulkProgress({ completed, total, currentName });
      };

      if (format === 'badges-zip') {
        const result = await downloadBatchVerificationBadgesZip({
          form,
          records: bulkTargetRecords,
          settings,
          format: 'both',
          origin,
          onProgress,
        });
        onToast(
          `Downloaded ${result.count} participant verification badge(s) (PNG + PDF): ${result.fileName}`,
          'success'
        );
      } else {
        const result =
          format === 'pdf'
            ? await downloadAllCertificatesPdf({
                form,
                records: bulkTargetRecords,
                settings,
                config,
                origin,
                nameOnly: bulkNameOnly,
                onProgress,
              })
            : await downloadAllCertificatesZip({
                form,
                records: bulkTargetRecords,
                settings,
                config,
                origin,
                nameOnly: bulkNameOnly,
                onProgress,
              });

        onToast(
          `Downloaded ${result.count} ${bulkNameOnly ? 'Name-Only ' : ''}certificate(s): ${result.fileName}`,
          'success'
        );
      }
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Bulk export failed.',
        'error'
      );
    } finally {
      setBulkExporting(null);
      setBulkProgress(null);
    }
  };

  const fittedNameSize = fittedFontSizes.participantName;
  const baseNameSize =
    config.fields.find((f) => f.key === 'participantName')?.fontSize || 68;
  const enabledFieldCount = config.fields.filter((f) => f.enabled).length;

  return (
    <div className="p-5 sm:p-6 space-y-6">
      {/* Enable & Automation Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3.5 cursor-pointer">
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Award className="w-4 h-4 text-[var(--brand-primary)]" />
              Enable Certificates for this Form
            </span>
            <span className="text-xs text-slate-600 block mt-0.5">
              Generates clean, QR-free certificates with each candidate&apos;s name auto-fitted in the certificate&apos;s primary text color.
            </span>
          </div>
          <input
            type="checkbox"
            disabled={readOnly}
            checked={config.enabled}
            onChange={(e) => onUpdateConfig({ ...config, enabled: e.target.checked })}
            className="w-5 h-5 accent-[var(--brand-primary)] shrink-0"
          />
        </label>

        <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3.5 cursor-pointer">
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Mail className="w-4 h-4 text-[var(--brand-primary)]" />
              Auto-Send Certificate on Submission
            </span>
            <span className="text-xs text-slate-600 block mt-0.5">
              Automatically emails the personalized PDF + PNG certificate to the candidate when they submit the form.
            </span>
          </div>
          <input
            type="checkbox"
            disabled={readOnly || !config.enabled}
            checked={config.enabled && config.autoSendOnSubmit}
            onChange={(e) =>
              onUpdateConfig({ ...config, enabled: true, autoSendOnSubmit: e.target.checked })
            }
            className="w-5 h-5 accent-[var(--brand-primary)] shrink-0"
          />
        </label>
      </div>

      {/* Template Upload & Field Mapping Row */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Certificate Background Template</h3>
            <p className="text-xs text-slate-600">
              Upload your PNG/JPG certificate artwork. Only the candidate&apos;s name is placed on top—automatically sized and matched to your certificate&apos;s primary text color (no QR code).
            </p>
          </div>
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleUploadTemplate}
              className="hidden"
            />
            <button
              type="button"
              disabled={readOnly}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] sm:min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all"
            >
              <Upload className="w-4 h-4 shrink-0" />
              Upload Template (PNG/JPG)
            </button>
            {config.templateDataUrl && (
              <button
                type="button"
                disabled={readOnly}
                onClick={() => {
                  onUpdateConfig({
                    ...config,
                    templateDataUrl: '',
                    autoMatchTextColor: true,
                    detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
                    fields: config.fields.map((f) =>
                      f.key === 'participantName'
                        ? { ...f, color: DEFAULT_CERT_PRIMARY_TEXT_COLOR }
                        : f
                    ),
                  });
                  onToast('Switched back to built-in branded certificate template.', 'info');
                }}
                className="min-h-[44px] sm:min-h-[40px] px-3.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                Use Built-in Template
              </button>
            )}
          </div>
        </div>

        {/* Built-in Ceremonial Diploma Style & Title Selector */}
        {!config.templateDataUrl && (
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">
                Built-in Ceremonial Certificate Design
              </span>
              <div className="flex items-center gap-2">
                <label
                  htmlFor="cert-subtitle-select"
                  className="text-[11px] font-semibold text-slate-500"
                >
                  Title:
                </label>
                <select
                  id="cert-subtitle-select"
                  data-testid="cert-subtitle-select"
                  disabled={readOnly}
                  value={config.certificateSubtitle || 'OF PARTICIPATION'}
                  onChange={(e) =>
                    onUpdateConfig({ ...config, certificateSubtitle: e.target.value })
                  }
                  className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                >
                  {CERTIFICATE_SUBTITLE_PRESETS.map((preset) => (
                    <option key={preset} value={preset}>
                      Certificate {preset.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {BUILT_IN_CERTIFICATE_THEMES.map((theme) => {
                const isSelected = (config.builtInTheme || 'royal-academic') === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    data-testid={`cert-theme-${theme.id}`}
                    disabled={readOnly}
                    onClick={() =>
                      onUpdateConfig({
                        ...config,
                        builtInTheme: theme.id,
                        detectedPrimaryTextColor: theme.primaryHex,
                        fields: config.fields.map((f) =>
                          f.key === 'participantName' ? { ...f, color: theme.primaryHex } : f
                        ),
                      })
                    }
                    className={`min-h-[54px] px-3 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-all ${
                      isSelected
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]/70 ring-1 ring-[var(--brand-primary)]/20'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className="w-8 h-8 rounded-lg border shrink-0 flex items-center justify-center shadow-2xs"
                      style={{
                        backgroundColor: theme.paperHex,
                        borderColor: theme.goldHex,
                      }}
                    >
                      <span
                        className="w-4 h-4 rounded-sm border"
                        style={{
                          backgroundColor: theme.primaryHex,
                          borderColor: theme.goldHex,
                        }}
                      />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs font-bold text-slate-900 truncate">
                        {theme.name}
                      </span>
                      <span className="block text-[11px] text-slate-500 truncate">
                        {theme.subtitle}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="cert-map-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Candidate Name Field
            </label>
            <select
              id="cert-map-name"
              disabled={readOnly}
              value={config.nameFieldId}
              onChange={(e) => onUpdateConfig({ ...config, nameFieldId: e.target.value })}
              className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              {form.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="cert-map-reg" className="block text-xs font-semibold text-slate-700 mb-1">
              Registration / Roll No Field
            </label>
            <select
              id="cert-map-reg"
              disabled={readOnly}
              value={config.regFieldId}
              onChange={(e) => onUpdateConfig({ ...config, regFieldId: e.target.value })}
              className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="">None</option>
              {form.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="cert-map-email" className="block text-xs font-semibold text-slate-700 mb-1">
              Candidate Email Field
            </label>
            <select
              id="cert-map-email"
              disabled={readOnly}
              value={config.emailFieldId}
              onChange={(e) => onUpdateConfig({ ...config, emailFieldId: e.target.value })}
              className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="">Auto-detect Email</option>
              {form.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Interactive Canvas Designer + Field Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Canvas Preview (7 cols) */}
        <div className="xl:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setTestLongName((v) => !v)}
                aria-pressed={testLongName}
                className={`min-h-[42px] sm:min-h-[38px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  testLongName
                    ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-primary)] text-[var(--brand-text-on-soft)]'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{testLongName ? 'Long Name: ON' : 'Test Long Name'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowGuides((v) => !v)}
                aria-pressed={showGuides}
                className="min-h-[42px] sm:min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Eye className="w-3.5 h-3.5 shrink-0" />
                <span>{showGuides ? 'Hide Guides' : 'Show Guides'}</span>
              </button>
            </div>

            {fittedNameSize !== undefined && (
              <span
                data-testid="certificate-autofit-badge"
                className="text-xs font-mono-tabular font-semibold text-slate-700"
              >
                Name: {fittedNameSize}px
                {fittedNameSize < baseNameSize ? ' (Auto-Fit)' : ' (Exact)'} ·{' '}
                {enabledFieldCount === 1 ? 'Name Only' : `${enabledFieldCount} Fields`}
              </span>
            )}
          </div>

          <div
            data-no-swipe="true"
            className="rounded-2xl border border-slate-200/90 bg-studio-mat p-4 sm:p-5 overflow-hidden"
          >
            <canvas
              ref={canvasRef}
              data-testid="certificate-studio-canvas"
              data-qr-code="disabled"
              data-primary-ink={appliedInkColor}
              onPointerDown={(e) => {
                if (readOnly) return;
                setIsDragging(true);
                positionSelectedFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!isDragging) return;
                positionSelectedFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={() => setIsDragging(false)}
              onPointerLeave={() => setIsDragging(false)}
              className={`w-full h-auto rounded-lg bg-white ring-1 ring-slate-900/10 shadow-[0_20px_48px_-18px_rgba(11,17,32,0.38)] block ${
                readOnly ? 'cursor-default' : 'cursor-crosshair'
              }`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Click or drag on the canvas to position <strong>{activeField?.label}</strong>.
            </span>
            <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => handleDownloadSample('png')}
                disabled={downloading !== null}
                className="min-h-[42px] sm:min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                {downloading === 'png' ? 'Rendering…' : 'Sample PNG'}
              </button>
              <button
                type="button"
                onClick={() => handleDownloadSample('pdf')}
                disabled={downloading !== null}
                className="min-h-[42px] sm:min-h-[38px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-all"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                {downloading === 'pdf' ? 'Rendering…' : 'Sample PDF'}
              </button>
            </div>
          </div>
        </div>

        {/* Field Styling & Placement Inspector (5 cols) */}
        <div className="xl:col-span-5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Candidate Name &amp; Text Placement
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Clean Name-Only default · No QR code added
              </p>
            </div>
            <button
              type="button"
              disabled={readOnly}
              onClick={handleApplyNameOnlyCleanMode}
              className="text-xs font-semibold text-[var(--brand-text-on-soft)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Name-Only
            </button>
          </div>

          {/* Primary Ink Auto-Match Banner */}
          <div className="rounded-xl bg-white border border-slate-200 p-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                aria-hidden="true"
                className="w-7 h-7 rounded-lg border border-slate-300 shrink-0 shadow-2xs"
                style={{ backgroundColor: appliedInkColor }}
              />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 truncate">
                  Primary Text Ink:{' '}
                  <span className="font-mono-tabular">{appliedInkColor}</span>
                </p>
                <p className="text-[11px] text-slate-500 truncate">
                  {config.autoMatchTextColor !== false
                    ? 'Matched to certificate ink'
                    : 'Custom manual ink color'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={readOnly || detectingColor}
              onClick={handleAutoDetectInkColor}
              className="min-h-[34px] px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 whitespace-nowrap hover:opacity-90"
            >
              <Pipette className="w-3 h-3" />
              {detectingColor ? 'Matching…' : 'Auto-Match'}
            </button>
          </div>

          {/* Field Selector Grid */}
          <div className="grid grid-cols-2 gap-1.5">
            {config.fields.map((field) => {
              const active = field.key === selectedKey;
              return (
                <button
                  key={field.key}
                  type="button"
                  onClick={() => setSelectedKey(field.key)}
                  className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-left text-xs font-semibold flex items-center justify-between gap-1.5 transition-colors ${
                    active
                      ? 'bg-white border-[var(--brand-primary)] text-slate-900 shadow-2xs'
                      : 'bg-white/70 border-slate-200 text-slate-600 hover:bg-white'
                  }`}
                >
                  <span className="truncate">{field.label}</span>
                  <span
                    className={`text-[10px] font-bold uppercase shrink-0 ${
                      field.enabled ? 'text-emerald-700' : 'text-slate-400'
                    }`}
                  >
                    {field.enabled ? 'On' : 'Off'}
                  </span>
                </button>
              );
            })}
          </div>

          {activeField && (
            <div className="rounded-xl bg-white border border-slate-200 p-3.5 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">{activeField.label}</span>
                {activeField.key !== 'participantName' ? (
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={activeField.enabled}
                      onChange={(e) => updateField(activeField.key, { enabled: e.target.checked })}
                      className="w-4 h-4 accent-[var(--brand-primary)]"
                    />
                    Show on Certificate
                  </label>
                ) : (
                  <span className="text-[11px] font-semibold text-[var(--brand-text-on-soft)]">
                    Always Shown · Auto-Fit
                  </span>
                )}
              </div>

              {/* X / Y Position Sliders */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="cert-slider-x"
                    className="flex justify-between text-[11px] font-medium text-slate-600 mb-1"
                  >
                    <span>Horizontal (X)</span>
                    <span className="font-mono-tabular">{activeField.x}%</span>
                  </label>
                  <input
                    id="cert-slider-x"
                    type="range"
                    min={5}
                    max={95}
                    step={0.5}
                    disabled={readOnly}
                    value={activeField.x}
                    onChange={(e) => updateField(activeField.key, { x: Number(e.target.value) })}
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cert-slider-y"
                    className="flex justify-between text-[11px] font-medium text-slate-600 mb-1"
                  >
                    <span>Vertical (Y)</span>
                    <span className="font-mono-tabular">{activeField.y}%</span>
                  </label>
                  <input
                    id="cert-slider-y"
                    type="range"
                    min={5}
                    max={95}
                    step={0.5}
                    disabled={readOnly}
                    value={activeField.y}
                    onChange={(e) => updateField(activeField.key, { y: Number(e.target.value) })}
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>
              </div>

              {/* Max Width & Base Font Size */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="cert-slider-width"
                    className="flex justify-between text-[11px] font-medium text-slate-600 mb-1"
                  >
                    <span>Max Text Box</span>
                    <span className="font-mono-tabular">{activeField.maxWidth}%</span>
                  </label>
                  <input
                    id="cert-slider-width"
                    type="range"
                    min={15}
                    max={92}
                    step={1}
                    disabled={readOnly}
                    value={activeField.maxWidth}
                    onChange={(e) =>
                      updateField(activeField.key, { maxWidth: Number(e.target.value) })
                    }
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cert-slider-size"
                    className="flex justify-between text-[11px] font-medium text-slate-600 mb-1"
                  >
                    <span>Base Font Size</span>
                    <span className="font-mono-tabular">{activeField.fontSize}px</span>
                  </label>
                  <input
                    id="cert-slider-size"
                    type="range"
                    min={16}
                    max={96}
                    step={2}
                    disabled={readOnly}
                    value={activeField.fontSize}
                    onChange={(e) =>
                      updateField(activeField.key, { fontSize: Number(e.target.value) })
                    }
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>
              </div>

              {/* Typography Controls */}
              <div>
                <label
                  htmlFor="cert-font-family"
                  className="block text-[11px] font-medium text-slate-600 mb-1"
                >
                  Font Family
                </label>
                <select
                  id="cert-font-family"
                  disabled={readOnly}
                  value={activeField.fontFamily}
                  onChange={(e) =>
                    updateField(activeField.key, {
                      fontFamily: e.target.value as CertificateFieldLayout['fontFamily'],
                    })
                  }
                  className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                >
                  {FONT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="cert-font-weight"
                    className="block text-[11px] font-medium text-slate-600 mb-1"
                  >
                    Weight
                  </label>
                  <select
                    id="cert-font-weight"
                    disabled={readOnly}
                    value={activeField.fontWeight}
                    onChange={(e) =>
                      updateField(activeField.key, {
                        fontWeight: e.target.value as CertificateFieldLayout['fontWeight'],
                      })
                    }
                    className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                  >
                    <option value="400">Regular</option>
                    <option value="600">SemiBold</option>
                    <option value="700">Bold</option>
                    <option value="800">ExtraBold</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="cert-text-align"
                    className="block text-[11px] font-medium text-slate-600 mb-1"
                  >
                    Align
                  </label>
                  <select
                    id="cert-text-align"
                    disabled={readOnly}
                    value={activeField.align}
                    onChange={(e) =>
                      updateField(activeField.key, {
                        align: e.target.value as CertificateFieldLayout['align'],
                      })
                    }
                    className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                  >
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="cert-text-color"
                    className="block text-[11px] font-medium text-slate-600 mb-1"
                  >
                    Text Color
                  </label>
                  <input
                    id="cert-text-color"
                    type="color"
                    disabled={readOnly}
                    value={activeField.color}
                    onChange={(e) => updateField(activeField.key, { color: e.target.value })}
                    className="w-full h-[36px] rounded-lg border border-slate-200 bg-white p-0.5 cursor-pointer"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bulk Download Certificates for ALL Participants at Once */}
      <div
        data-testid="bulk-certificate-download-panel"
        className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/45 p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-2xl">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[var(--brand-primary)]" />
              Bulk Download Certificates for All Participants
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Upload your blank certificate above, drag <strong>Candidate Name</strong> onto the blank line, and download personalized certificates for all participants at once—only each participant&apos;s auto-fitted name is added.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:inline-flex rounded-xl border border-slate-200 bg-white p-1 shrink-0 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setBulkScope('all')}
              aria-pressed={bulkScope === 'all'}
              className={`min-h-[40px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center transition-colors whitespace-nowrap ${
                bulkScope === 'all'
                  ? 'bg-[var(--brand-primary)] text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              All ({formRecords.length})
            </button>
            <button
              type="button"
              onClick={() => setBulkScope('verified')}
              aria-pressed={bulkScope === 'verified'}
              className={`min-h-[40px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center transition-colors whitespace-nowrap ${
                bulkScope === 'verified'
                  ? 'bg-[var(--brand-primary)] text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Verified ({verifiedFormRecords.length})
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={bulkNameOnly}
              onChange={(e) => setBulkNameOnly(e.target.checked)}
              className="w-4 h-4 accent-[var(--brand-primary)] shrink-0"
            />
            Name Only on Blank Certificate (auto-fit &amp; primary ink color — nothing else added)
          </label>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              data-testid="bulk-download-pdf-btn"
              onClick={() => void handleBulkExportAll('pdf')}
              disabled={bulkExporting !== null || bulkTargetRecords.length === 0}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs whitespace-nowrap active:scale-[0.98] transition-all"
            >
              <FileText className="w-4 h-4 shrink-0" />
              {bulkExporting === 'pdf'
                ? 'Building PDF…'
                : `Download All (${bulkTargetRecords.length}) · 1 PDF`}
            </button>
            <button
              type="button"
              data-testid="bulk-download-zip-btn"
              onClick={() => void handleBulkExportAll('zip')}
              disabled={bulkExporting !== null || bulkTargetRecords.length === 0}
              className="min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs whitespace-nowrap active:scale-[0.98] transition-all"
            >
              <Archive className="w-4 h-4 shrink-0" />
              {bulkExporting === 'zip'
                ? 'Packing ZIP…'
                : `Download All PNGs (${bulkTargetRecords.length}) · ZIP`}
            </button>
            <button
              type="button"
              data-testid="bulk-download-badges-zip-btn"
              onClick={() => void handleBulkExportAll('badges-zip')}
              disabled={bulkExporting !== null || bulkTargetRecords.length === 0}
              className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs whitespace-nowrap active:scale-[0.98] transition-all"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {bulkExporting === 'badges-zip'
                ? 'Packing Badges ZIP…'
                : `Verification Badges (${bulkTargetRecords.length}) · ZIP`}
            </button>
          </div>
        </div>

        {bulkProgress && (
          <div className="rounded-xl bg-white border border-slate-200 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
              <span>
                Generating {bulkProgress.completed} of {bulkProgress.total}
                {bulkProgress.currentName ? `: ${bulkProgress.currentName}` : '…'}
              </span>
              <span className="font-mono-tabular">
                {Math.round((bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100)}%
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-[var(--brand-primary)] transition-all duration-150"
                style={{
                  width: `${Math.round((bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Automated Email Template */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3.5">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Certificate Email Subject &amp; Message Template</h3>
          <p className="text-xs text-slate-600">
            Supports merge tags:{' '}
            <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">{'{{Participant Name}}'}</code>{' '}
            <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">{'{{Event Title}}'}</code>{' '}
            <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">{'{{Certificate ID}}'}</code>{' '}
            <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">{'{{Department}}'}</code>
          </p>
        </div>

        <div>
          <label htmlFor="cert-email-subject" className="block text-xs font-semibold text-slate-700 mb-1">
            Email Subject
          </label>
          <input
            id="cert-email-subject"
            type="text"
            disabled={readOnly}
            value={config.emailSubject}
            onChange={(e) => onUpdateConfig({ ...config, emailSubject: e.target.value })}
            className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900"
          />
        </div>

        <div>
          <label htmlFor="cert-email-body" className="block text-xs font-semibold text-slate-700 mb-1">
            Email Message Body
          </label>
          <textarea
            id="cert-email-body"
            rows={4}
            disabled={readOnly}
            value={config.emailBody}
            onChange={(e) => onUpdateConfig({ ...config, emailBody: e.target.value })}
            className="w-full rounded-xl border border-slate-200 p-3.5 text-xs text-slate-900 leading-relaxed"
          />
        </div>
      </div>
    </div>
  );
};

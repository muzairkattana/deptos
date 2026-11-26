import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Download,
  Eye,
  Mail,
  Move,
  RotateCcw,
  Sparkles,
  Upload,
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
  createDefaultCertificateConfig,
  createDefaultCertificateFields,
  downloadCertificatePdf,
  downloadCertificatePng,
  renderCertificateToCanvas,
} from '../utils/certificateEngine';
import { compressImageFileToDataUrl } from '../utils/mobileFileShare';

interface CertificateStudioProps {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  readOnly?: boolean;
  onUpdateConfig: (config: CertificateConfig) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const FONT_OPTIONS: Array<{ value: CertificateFieldLayout['fontFamily']; label: string }> = [
  { value: 'Georgia, serif', label: 'Ceremonial Serif (Georgia)' },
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
    () => form.certificateConfig || createDefaultCertificateConfig(form, settings),
    [form, settings]
  );

  const [selectedKey, setSelectedKey] = useState<CertificateFieldKey>('participantName');
  const [showGuides, setShowGuides] = useState(true);
  const [testLongName, setTestLongName] = useState(false);
  const [fittedFontSizes, setFittedFontSizes] = useState<Record<string, number>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [downloading, setDownloading] = useState<'png' | 'pdf' | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        [config.emailFieldId]: 'participant@organization.edu',
      },
    };
  }, [records, form.id, config.nameFieldId, config.regFieldId, config.emailFieldId]);

  const activeField =
    config.fields.find((f) => f.key === selectedKey) || config.fields[0];

  const updateField = (key: CertificateFieldKey, patch: Partial<CertificateFieldLayout>) => {
    if (readOnly) return;
    onUpdateConfig({
      ...config,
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
        if (active) setFittedFontSizes(res.fittedFontSizes);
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
        onUpdateConfig({ ...config, templateDataUrl: dataUrl, enabled: true });
        onToast('Optimized certificate background saved to IndexedDB.', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to upload certificate template.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const positionSelectedFromPointer = (clientX: number, clientY: number) => {
    if (readOnly || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(5, Math.min(95, Math.round(((clientX - rect.left) / rect.width) * 1000) / 10));
    const yPct = Math.max(5, Math.min(95, Math.round(((clientY - rect.top) / rect.height) * 1000) / 10));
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

  const fittedNameSize = fittedFontSizes.participantName;
  const baseNameSize =
    config.fields.find((f) => f.key === 'participantName')?.fontSize || 66;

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
            <span className="text-xs text-slate-500 block mt-0.5">
              Unlocks per-participant certificate generation, preview, download, and email dispatch.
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
            <span className="text-xs text-slate-500 block mt-0.5">
              Automatically emails PDF + PNG certificate to the participant when they submit the public form.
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
            <p className="text-xs text-slate-500">
              Upload your high-resolution PNG/JPG artwork (stored permanently in IndexedDB) or use the built-in branded template.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
              className="min-h-[40px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload Template (PNG/JPG)
            </button>
            {config.templateDataUrl && (
              <button
                type="button"
                disabled={readOnly}
                onClick={() => {
                  onUpdateConfig({ ...config, templateDataUrl: '' });
                  onToast('Switched back to built-in branded certificate template.', 'info');
                }}
                className="min-h-[40px] px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Use Built-in Template
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="cert-map-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Participant Name Field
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
              Participant Email Field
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
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setTestLongName((v) => !v)}
                aria-pressed={testLongName}
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  testLongName
                    ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-primary)] text-[var(--brand-text-on-soft)]'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                {testLongName ? 'Long Name Auto-Fit: ON' : 'Test Very Long Name'}
              </button>

              <button
                type="button"
                onClick={() => setShowGuides((v) => !v)}
                aria-pressed={showGuides}
                className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                {showGuides ? 'Hide Guides' : 'Show Guides'}
              </button>
            </div>

            {fittedNameSize !== undefined && (
              <span
                data-testid="certificate-autofit-badge"
                className="text-[11px] font-mono-tabular font-semibold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700"
              >
                Name Size: {fittedNameSize}px
                {fittedNameSize < baseNameSize ? ` (Auto-Fit from ${baseNameSize}px)` : ' (Exact)'}
              </span>
            )}
          </div>

          <div
            data-no-swipe="true"
            className="rounded-2xl border border-slate-200 bg-slate-100 p-2.5 overflow-hidden shadow-inner"
          >
            <canvas
              ref={canvasRef}
              data-testid="certificate-studio-canvas"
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
              className={`w-full h-auto rounded-xl bg-white shadow-sm block ${
                readOnly ? 'cursor-default' : 'cursor-crosshair'
              }`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Click or drag on the canvas to position <strong>{activeField?.label}</strong>.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleDownloadSample('png')}
                disabled={downloading !== null}
                className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                {downloading === 'png' ? 'Rendering…' : 'Sample PNG'}
              </button>
              <button
                type="button"
                onClick={() => handleDownloadSample('pdf')}
                disabled={downloading !== null}
                className="min-h-[36px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                {downloading === 'pdf' ? 'Rendering…' : 'Sample PDF'}
              </button>
            </div>
          </div>
        </div>

        {/* Field Styling & Placement Inspector (5 cols) */}
        <div className="xl:col-span-5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Dynamic Fields &amp; Auto-Fit Box
            </h3>
            <button
              type="button"
              disabled={readOnly}
              onClick={() =>
                onUpdateConfig({
                  ...config,
                  fields: createDefaultCertificateFields(settings.accentColor || '#2563EB'),
                })
              }
              className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Layout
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
                      : 'bg-white/60 border-slate-200 text-slate-600 hover:bg-white'
                  }`}
                >
                  <span className="truncate">{field.label}</span>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      field.enabled ? 'bg-emerald-500' : 'bg-slate-300'
                    }`}
                  />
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
                    Visible
                  </label>
                ) : (
                  <span className="text-[11px] font-semibold text-[var(--brand-text-on-soft)]">
                    Required
                  </span>
                )}
              </div>

              {/* X / Y Position Sliders */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="flex justify-between text-[11px] font-medium text-slate-600 mb-1">
                    <span>Horizontal (X)</span>
                    <span className="font-mono-tabular">{activeField.x}%</span>
                  </label>
                  <input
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
                  <label className="flex justify-between text-[11px] font-medium text-slate-600 mb-1">
                    <span>Vertical (Y)</span>
                    <span className="font-mono-tabular">{activeField.y}%</span>
                  </label>
                  <input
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

              {/* Max Width & Font / QR Size */}
              <div className="grid grid-cols-2 gap-3">
                {activeField.key !== 'qrCode' && (
                  <div>
                    <label className="flex justify-between text-[11px] font-medium text-slate-600 mb-1">
                      <span>Max Text Box</span>
                      <span className="font-mono-tabular">{activeField.maxWidth}%</span>
                    </label>
                    <input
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
                )}
                <div className={activeField.key === 'qrCode' ? 'col-span-2' : ''}>
                  <label className="flex justify-between text-[11px] font-medium text-slate-600 mb-1">
                    <span>{activeField.key === 'qrCode' ? 'QR Size (px)' : 'Base Font Size'}</span>
                    <span className="font-mono-tabular">{activeField.fontSize}px</span>
                  </label>
                  <input
                    type="range"
                    min={activeField.key === 'qrCode' ? 90 : 16}
                    max={activeField.key === 'qrCode' ? 240 : 96}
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

              {/* Typography Controls for Text Fields */}
              {activeField.key !== 'qrCode' && (
                <>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Font Family
                    </label>
                    <select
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
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Weight
                      </label>
                      <select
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
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Align
                      </label>
                      <select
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
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Color
                      </label>
                      <input
                        type="color"
                        disabled={readOnly}
                        value={activeField.color}
                        onChange={(e) => updateField(activeField.key, { color: e.target.value })}
                        className="w-full h-[36px] rounded-lg border border-slate-200 bg-white p-0.5 cursor-pointer"
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Automated Email Template */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3.5">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Certificate Email Subject &amp; Message Template</h3>
          <p className="text-xs text-slate-500">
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

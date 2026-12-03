import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  FolderArchive,
  ImagePlus,
  Mail,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Sliders,
  Trash2,
  Type,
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
  analyzeUploadedCertificateTemplate,
  applyDetectedTemplateToConfig,
  buildNameOnlyCertificateConfig,
  computeCertificateCanvasSize,
  createDefaultCertificateConfig,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  downloadAllCertificatesPdf,
  downloadAllCertificatesZip,
  downloadBatchCertificatesPdfZip,
  downloadCertificatePdf,
  downloadCertificatePng,
  evaluateNamePlacementClearanceFromPixels,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  removeCertificateTemplateFromConfig,
  renderCertificateToCanvas,
  resolveParticipantNameForRecord,
  type NamePlacementClearance,
} from '../utils/certificateEngine';
import { ConfirmDialog } from './ConfirmDialog';

interface CertificateStudioProps {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  readOnly?: boolean;
  onUpdateConfig: (config: CertificateConfig) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const FONT_OPTIONS: Array<{ value: CertificateFieldLayout['fontFamily']; label: string }> = [
  { value: '"Cormorant Garamond", Georgia, serif', label: 'Cormorant Garamond (Classic Serif)' },
  { value: '"Cinzel", Georgia, serif', label: 'Cinzel (Engraved Roman)' },
  { value: 'Georgia, serif', label: 'Georgia (Traditional Serif)' },
  { value: '"Plus Jakarta Sans", sans-serif', label: 'Plus Jakarta Sans (Modern)' },
  { value: '"DM Sans", sans-serif', label: 'DM Sans (Clean Minimal)' },
  { value: '"JetBrains Mono", monospace', label: 'JetBrains Mono (Monospace)' },
];

const WEIGHT_OPTIONS: Array<{ value: CertificateFieldLayout['fontWeight']; label: string }> = [
  { value: '400', label: 'Regular' },
  { value: '600', label: 'SemiBold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'ExtraBold' },
];

interface CachedSampleBuffer {
  src: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  naturalWidth: number;
  naturalHeight: number;
}

export const CertificateStudio: React.FC<CertificateStudioProps> = ({
  form,
  records,
  settings,
  readOnly = false,
  onUpdateConfig,
  onToast,
}) => {
  const config = useMemo(
    () =>
      normalizeCertificateConfig(
        form.certificateConfig || createDefaultCertificateConfig(form, settings)
      ),
    [form, settings]
  );

  const hasTemplate = hasUploadedCertificateTemplate(config);

  const formRecords = useMemo(
    () => records.filter((r) => r.formId === form.id),
    [records, form.id]
  );
  const verifiedFormRecords = useMemo(
    () => formRecords.filter((r) => r.status === 'Verified'),
    [formRecords]
  );

  const [selectedFieldKey, setSelectedFieldKey] = useState<CertificateFieldKey>('participantName');
  const [showGuides, setShowGuides] = useState(true);
  const [stressTestLongName, setStressTestLongName] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [fittedFontSizes, setFittedFontSizes] = useState<Record<string, number>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [isDragOverDropzone, setIsDragOverDropzone] = useState(false);
  const [analyzingTemplate, setAnalyzingTemplate] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'png' | 'pdf' | null>(null);
  const [bulkScope, setBulkScope] = useState<'all' | 'verified'>('all');
  const [bulkExporting, setBulkExporting] = useState<'pdf' | 'pdf-zip' | 'png-zip' | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{
    completed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [sampleBuffer, setSampleBuffer] = useState<CachedSampleBuffer | null>(null);
  const [showAdvancedMapping, setShowAdvancedMapping] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Keep preview index bounded when form or records change
  useEffect(() => {
    setPreviewIndex((prev) => {
      if (formRecords.length === 0) return 0;
      return Math.min(prev, formRecords.length - 1);
    });
  }, [form.id, formRecords.length]);

  const activePreviewRecord = useMemo<FormRecord>(() => {
    const existing = formRecords[previewIndex];
    if (existing) return existing;
    return {
      id: 'rec-preview-sample',
      formId: form.id,
      submittedAt: new Date().toISOString(),
      status: 'Verified',
      syncState: 'Synced',
      data: {
        [config.nameFieldId || 'fullName']: 'Muhammad Abdullah Khan',
        [config.regFieldId || 'regNo']: 'CS-2026-042',
        [config.emailFieldId || 'email']: 'participant@university.edu',
      },
    };
  }, [formRecords, previewIndex, form.id, config.nameFieldId, config.regFieldId, config.emailFieldId]);

  const activeParticipantDisplayName = useMemo(() => {
    if (stressTestLongName) return 'Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi';
    if (formRecords.length === 0) return 'Muhammad Abdullah Khan (Sample)';
    return resolveParticipantNameForRecord(activePreviewRecord, config, previewIndex);
  }, [stressTestLongName, formRecords.length, activePreviewRecord, config, previewIndex]);

  const selectedField =
    config.fields.find((f) => f.key === selectedFieldKey) || config.fields[0];

  const participantNameField =
    config.fields.find((f) => f.key === 'participantName') || config.fields[0];

  const isNameOnlyMode = useMemo(() => {
    const enabledKeys = config.fields.filter((f) => f.enabled).map((f) => f.key);
    return enabledKeys.length === 1 && enabledKeys[0] === 'participantName';
  }, [config.fields]);

  const targetBulkRecords = bulkScope === 'verified' ? verifiedFormRecords : formRecords;

  // Populate cached pixel buffer for real-time overlap checking whenever template changes
  useEffect(() => {
    if (!hasTemplate) {
      setSampleBuffer(null);
      return;
    }
    if (sampleBuffer && sampleBuffer.src === config.templateDataUrl) {
      return;
    }
    let cancelled = false;
    analyzeUploadedCertificateTemplate(config.templateDataUrl)
      .then((res) => {
        if (cancelled) return;
        setSampleBuffer({
          src: config.templateDataUrl,
          width: res.sampleWidth,
          height: res.sampleHeight,
          rgba: res.sampledRgba,
          naturalWidth: res.width,
          naturalHeight: res.height,
        });
      })
      .catch(() => {
        if (!cancelled) setSampleBuffer(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasTemplate, config.templateDataUrl, sampleBuffer]);

  // Real-time clearance / ink-overlap evaluation for Candidate Name
  const nameClearance = useMemo<NamePlacementClearance | null>(() => {
    if (!hasTemplate || !sampleBuffer || !participantNameField) return null;
    const refCanvas = computeCertificateCanvasSize(
      sampleBuffer.naturalWidth,
      sampleBuffer.naturalHeight
    );
    return evaluateNamePlacementClearanceFromPixels(
      sampleBuffer.rgba,
      sampleBuffer.width,
      sampleBuffer.height,
      {
        x: participantNameField.x,
        y: participantNameField.y,
        maxWidth: participantNameField.maxWidth,
        fontSize: fittedFontSizes.participantName || participantNameField.fontSize,
        align: participantNameField.align,
      },
      refCanvas.height
    );
  }, [hasTemplate, sampleBuffer, participantNameField, fittedFontSizes.participantName]);

  // Live HTML5 Canvas renderer
  useEffect(() => {
    if (!hasTemplate) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      renderCertificateToCanvas(canvas, {
        form,
        record: activePreviewRecord,
        settings,
        config,
        origin: window.location.origin,
        showBoundingGuides: showGuides,
        overrideValues: stressTestLongName
          ? { participantName: 'Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi' }
          : undefined,
      })
        .then((res) => {
          if (!cancelled) {
            setFittedFontSizes(res.fittedFontSizes);
          }
        })
        .catch(() => {});
    }, 35);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasTemplate, form, activePreviewRecord, settings, config, showGuides, stressTestLongName]);

  const updateField = useCallback(
    (key: CertificateFieldKey, patch: Partial<CertificateFieldLayout>) => {
      const nextFields = config.fields.map((f) => (f.key === key ? { ...f, ...patch } : f));
      const nextConfig: CertificateConfig = { ...config, fields: nextFields };
      if (key === 'participantName' && patch.color !== undefined) {
        nextConfig.autoMatchTextColor = false;
      }
      onUpdateConfig(nextConfig);
    },
    [config, onUpdateConfig]
  );

  const processCertificateFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      onToast('Please upload a PNG, JPG, or WebP certificate image.', 'warning');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      onToast('Certificate image is too large (max 15 MB).', 'warning');
      return;
    }

    setAnalyzingTemplate(true);
    try {
      const rawDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Unable to read image file.'));
        reader.readAsDataURL(file);
      });

      // Optimize very large uploads (> 2000px edge) while keeping razor-sharp print clarity & exact aspect ratio
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode uploaded certificate image.'));
        el.src = rawDataUrl;
      });

      const naturalW = img.naturalWidth || img.width;
      const naturalH = img.naturalHeight || img.height;
      const maxEdge = 1800;
      const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH));
      const targetW = Math.max(320, Math.round(naturalW * scale));
      const targetH = Math.max(320, Math.round(naturalH * scale));

      const comp = document.createElement('canvas');
      comp.width = targetW;
      comp.height = targetH;
      const cctx = comp.getContext('2d');
      let finalDataUrl = rawDataUrl;
      if (cctx) {
        cctx.fillStyle = '#FFFFFF';
        cctx.fillRect(0, 0, targetW, targetH);
        cctx.drawImage(img, 0, 0, targetW, targetH);
        const isPng = file.type === 'image/png';
        const pngAttempt = isPng ? comp.toDataURL('image/png') : comp.toDataURL('image/jpeg', 0.92);
        // Keep stored template under ~1.2 MB so Firestore/IndexedDB sync stays fast & reliable
        finalDataUrl =
          pngAttempt.length > 1_400_000 ? comp.toDataURL('image/jpeg', 0.88) : pngAttempt;
      }

      // Run automatic blank name-area detection + primary typography ink extraction
      const analysis = await analyzeUploadedCertificateTemplate(
        finalDataUrl,
        DEFAULT_CERT_PRIMARY_TEXT_COLOR
      );

      setSampleBuffer({
        src: finalDataUrl,
        width: analysis.sampleWidth,
        height: analysis.sampleHeight,
        rgba: analysis.sampledRgba,
        naturalWidth: analysis.width,
        naturalHeight: analysis.height,
      });

      const updatedConfig = applyDetectedTemplateToConfig(config, {
        templateDataUrl: finalDataUrl,
        templateFileName: file.name,
        width: analysis.width,
        height: analysis.height,
        primaryInkColor: analysis.primaryInkColor,
        nameSlot: analysis.nameSlot,
      });

      setSelectedFieldKey('participantName');
      onUpdateConfig(updatedConfig);

      const methodSummary =
        analysis.nameSlot.method === 'underline'
          ? 'detected name line'
          : analysis.nameSlot.method === 'blank-band'
            ? 'detected blank name area'
            : 'centered canvas area';
      onToast(
        `Certificate saved for "${form.title}" — ${methodSummary} & matched ${analysis.primaryInkColor} ink for all ${formRecords.length} participant(s).`,
        'success'
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Failed to process certificate image.',
        'error'
      );
    } finally {
      setAnalyzingTemplate(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void processCertificateFile(file);
    }
  };

  const handleReDetectNameSlot = async () => {
    if (!hasTemplate || readOnly) return;
    setAnalyzingTemplate(true);
    try {
      const analysis = await analyzeUploadedCertificateTemplate(
        config.templateDataUrl,
        DEFAULT_CERT_PRIMARY_TEXT_COLOR
      );
      setSampleBuffer({
        src: config.templateDataUrl,
        width: analysis.sampleWidth,
        height: analysis.sampleHeight,
        rgba: analysis.sampledRgba,
        naturalWidth: analysis.width,
        naturalHeight: analysis.height,
      });
      const updated = applyDetectedTemplateToConfig(config, {
        templateDataUrl: config.templateDataUrl,
        templateFileName: config.templateFileName,
        width: analysis.width,
        height: analysis.height,
        primaryInkColor: analysis.primaryInkColor,
        nameSlot: analysis.nameSlot,
      });
      setSelectedFieldKey('participantName');
      onUpdateConfig(updated);
      onToast(
        `Snapped Candidate Name to blank area (${analysis.nameSlot.x}%, ${analysis.nameSlot.y}%) with ${analysis.primaryInkColor} ink.`,
        'success'
      );
    } catch {
      onToast('Could not re-analyze certificate artwork.', 'error');
    } finally {
      setAnalyzingTemplate(false);
    }
  };

  const handleRemoveCertificate = () => {
    setConfirmRemoveOpen(false);
    setSampleBuffer(null);
    onUpdateConfig(removeCertificateTemplateFromConfig(config));
    onToast(`Removed certificate template from "${form.title}".`, 'info');
  };

  const updatePointerCoordinates = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !selectedField || readOnly) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(5, Math.min(95, ((clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(5, Math.min(95, ((clientY - rect.top) / rect.height) * 100));
    updateField(selectedField.key, {
      x: Math.round(xPct * 10) / 10,
      y: Math.round(yPct * 10) / 10,
    });
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    updatePointerCoordinates(e.clientX, e.clientY);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDragging || readOnly) return;
    updatePointerCoordinates(e.clientX, e.clientY);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDragging) {
      setIsDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if already released
      }
    }
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (readOnly || !selectedField) return;
    const step = e.shiftKey ? 2 : 0.5;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      updateField(selectedField.key, { x: Math.max(5, Math.round((selectedField.x - step) * 10) / 10) });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      updateField(selectedField.key, { x: Math.min(95, Math.round((selectedField.x + step) * 10) / 10) });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      updateField(selectedField.key, { y: Math.max(5, Math.round((selectedField.y - step) * 10) / 10) });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      updateField(selectedField.key, { y: Math.min(95, Math.round((selectedField.y + step) * 10) / 10) });
    }
  };

  const handleDownloadPreview = async (format: 'png' | 'pdf') => {
    setDownloadingFormat(format);
    try {
      const payload = {
        form,
        record: activePreviewRecord,
        settings,
        config,
        origin: window.location.origin,
        overrideValues: stressTestLongName
          ? { participantName: 'Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi' }
          : undefined,
      };
      const file =
        format === 'pdf'
          ? await downloadCertificatePdf(payload)
          : await downloadCertificatePng(payload);
      onToast(`Downloaded ${file}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to export certificate.', 'error');
    } finally {
      setDownloadingFormat(null);
    }
  };

  const handleBulkExport = async (mode: 'pdf' | 'pdf-zip' | 'png-zip') => {
    if (targetBulkRecords.length === 0) {
      onToast(
        bulkScope === 'verified'
          ? 'No verified participants yet for this form.'
          : 'No participants registered for this form yet.',
        'warning'
      );
      return;
    }

    setBulkExporting(mode);
    setBulkProgress({ completed: 0, total: targetBulkRecords.length, currentName: '' });
    try {
      if (mode === 'pdf') {
        const res = await downloadAllCertificatesPdf({
          form,
          records: targetBulkRecords,
          settings,
          config,
          origin: window.location.origin,
          nameOnly: isNameOnlyMode,
          onProgress: (completed, total, currentName) =>
            setBulkProgress({ completed, total, currentName }),
        });
        onToast(`Downloaded combined PDF for ${res.count} participant(s): ${res.fileName}`, 'success');
      } else if (mode === 'pdf-zip') {
        const res = await downloadBatchCertificatesPdfZip({
          form,
          records: targetBulkRecords,
          settings,
          config,
          styleMode: isNameOnlyMode ? 'nameOnly' : 'configured',
          origin: window.location.origin,
          onProgress: (completed, total, currentName) =>
            setBulkProgress({ completed, total, currentName }),
        });
        onToast(`Downloaded ${res.count} individual PDF certificates: ${res.fileName}`, 'success');
      } else {
        const res = await downloadAllCertificatesZip({
          form,
          records: targetBulkRecords,
          settings,
          config,
          origin: window.location.origin,
          nameOnly: isNameOnlyMode,
          onProgress: (completed, total, currentName) =>
            setBulkProgress({ completed, total, currentName }),
        });
        onToast(`Downloaded ${res.count} high-res PNG certificates: ${res.fileName}`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk certificate export failed.', 'error');
    } finally {
      setBulkExporting(null);
      setBulkProgress(null);
    }
  };

  const handleToggleAutoMatchInk = async (enabled: boolean) => {
    if (!enabled) {
      onUpdateConfig({ ...config, autoMatchTextColor: false });
      return;
    }
    setAnalyzingTemplate(true);
    try {
      const analysis = await analyzeUploadedCertificateTemplate(
        config.templateDataUrl,
        DEFAULT_CERT_PRIMARY_TEXT_COLOR
      );
      onUpdateConfig(
        normalizeCertificateConfig(
          {
            ...config,
            autoMatchTextColor: true,
            detectedPrimaryTextColor: analysis.primaryInkColor,
            fields: config.fields.map((f) => ({
              ...f,
              color: analysis.primaryInkColor,
            })),
          },
          analysis.primaryInkColor
        )
      );
      onToast(`Matched certificate primary ink (${analysis.primaryInkColor}).`, 'success');
    } finally {
      setAnalyzingTemplate(false);
    }
  };

  const hiddenUploadInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      data-testid="certificate-upload-input"
      onChange={handleFileInputChange}
      className="hidden"
    />
  );

  // ============================================================================
  // STATE 1: NO CERTIFICATE UPLOADED YET FOR THIS FORM (Zero default design!)
  // ============================================================================
  if (!hasTemplate) {
    return (
      <div className="space-y-5" data-testid="certificate-studio-empty">
        {hiddenUploadInput}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!readOnly) setIsDragOverDropzone(true);
          }}
          onDragLeave={() => setIsDragOverDropzone(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOverDropzone(false);
            if (readOnly) return;
            const droppedFile = e.dataTransfer.files?.[0];
            if (droppedFile) void processCertificateFile(droppedFile);
          }}
          className={`rounded-2xl border-2 border-dashed p-7 sm:p-10 text-center transition-all ${
            isDragOverDropzone
              ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]'
              : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
          }`}
        >
          <div className="w-14 h-14 rounded-2xl bg-white border border-slate-200 shadow-xs flex items-center justify-center mx-auto text-[var(--brand-primary)]">
            {analyzingTemplate ? (
              <RefreshCw className="w-6 h-6 animate-spin" />
            ) : (
              <ImagePlus className="w-6 h-6" />
            )}
          </div>

          <h3 className="text-lg font-bold text-slate-900 mt-4 tracking-tight">
            Upload Certificate Template for this Form
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 mt-1.5 max-w-xl mx-auto leading-relaxed">
            Upload your custom blank certificate artwork (PNG, JPG, or WebP). It is saved
            specifically for <span className="font-semibold text-slate-900">{form.title}</span>,
            automatically detects the blank name-filling zone so names never overlap printed text,
            matches your primary ink color, and applies to{' '}
            <span className="font-semibold text-slate-900">
              all {formRecords.length} participant{formRecords.length === 1 ? '' : 's'}
            </span>
            .
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              disabled={readOnly || analyzingTemplate}
              data-testid="certificate-upload-btn"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xs transition-colors"
            >
              <Upload className="w-4 h-4" />
              {analyzingTemplate ? 'Analyzing Name Area…' : 'Upload Certificate Image'}
            </button>
          </div>

          <p className="text-[11px] text-slate-500 mt-3">
            Drag &amp; drop a file here or click upload · Supports landscape &amp; portrait certificates (PNG, JPG, WebP)
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <ScanSearch className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Smart Blank-Area Detection
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Automatically finds the name underline or open horizontal blank band and sizes text so
              participant names never collide with printed headings or signatures.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <Type className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Matched Primary Ink &amp; Auto-Fit
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Extracts your certificate&apos;s primary text ink color automatically and scales extra-long
              names down cleanly so every name stays centered inside the slot.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <Users className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Applied to Every Participant
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Once uploaded, preview every participant live on your certificate and export all
              certificates in one click as a combined PDF, PDF ZIP, or PNG ZIP.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // STATE 2: CUSTOM CERTIFICATE UPLOADED & SAVED FOR THIS FORM
  // ============================================================================
  const detectedSlot = config.detectedNameSlot;
  const detectionLabel =
    detectedSlot?.method === 'underline'
      ? `Auto-detected name line at ${detectedSlot.lineY ?? detectedSlot.y}%`
      : detectedSlot?.method === 'blank-band'
        ? `Auto-detected blank zone (${detectedSlot.bandTopPct ?? ''}–${detectedSlot.bandBottomPct ?? ''}%)`
        : 'Custom placement active';

  return (
    <div className="space-y-4" data-testid="certificate-studio-active">
      {hiddenUploadInput}

      {/* Top Saved Template Summary Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Award className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 truncate">
              {config.templateFileName || 'Saved Certificate Template'}
            </h3>
            <span className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Saved for this form
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {config.templateWidth && config.templateHeight
              ? `${config.templateWidth} × ${config.templateHeight} px · `
              : ''}
            {formRecords.length} participant{formRecords.length === 1 ? '' : 's'} ready ·{' '}
            {isNameOnlyMode ? 'Clean Name-Only Mode' : `${config.fields.filter((f) => f.enabled).length} active fields`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={readOnly || analyzingTemplate}
            onClick={() => fileInputRef.current?.click()}
            data-testid="certificate-replace-btn"
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Replace Template
          </button>

          <button
            type="button"
            disabled={readOnly || analyzingTemplate}
            onClick={handleReDetectNameSlot}
            data-testid="certificate-redetect-btn"
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <ScanSearch className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
            {analyzingTemplate ? 'Detecting…' : 'Re-Detect Name Area'}
          </button>

          <button
            type="button"
            disabled={readOnly}
            onClick={() => setConfirmRemoveOpen(true)}
            data-testid="certificate-remove-btn"
            className="min-h-[40px] px-3.5 rounded-xl border border-red-200 bg-red-50/50 hover:bg-red-50 disabled:opacity-45 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Remove
          </button>

          <label className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-slate-50/80 inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={config.enabled}
              onChange={(e) => onUpdateConfig({ ...config, enabled: e.target.checked })}
              className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)] focus:ring-[var(--brand-primary)]"
            />
            {config.enabled ? 'Active' : 'Paused'}
          </label>
        </div>
      </div>

      {/* Real-Time Placement Clearance / Overlap Feedback Strip */}
      {nameClearance && (
        <div
          data-testid="certificate-clearance-banner"
          data-clearance-status={nameClearance.status}
          className={`rounded-xl border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
            nameClearance.status === 'clear'
              ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
              : nameClearance.status === 'tight'
                ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                : 'border-red-200 bg-red-50/70 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {nameClearance.status === 'clear' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle
                className={`w-4 h-4 shrink-0 ${
                  nameClearance.status === 'overlap' ? 'text-red-600' : 'text-amber-600'
                }`}
              />
            )}
            <span className="font-semibold">{nameClearance.message}</span>
            <span className="hidden md:inline text-[11px] opacity-80">· {detectionLabel}</span>
          </div>
          {nameClearance.status === 'overlap' && !readOnly && (
            <button
              type="button"
              onClick={handleReDetectNameSlot}
              className="self-start sm:self-auto px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Crosshair className="w-3.5 h-3.5" />
              Snap to Blank Area
            </button>
          )}
        </div>
      )}

      {/* Main Studio Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Live Interactive All-Participants Preview + Bulk Export */}
        <div className="xl:col-span-8 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            {/* All-Participants Live Preview Switcher */}
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  data-testid="cert-prev-participant"
                  disabled={formRecords.length <= 1}
                  onClick={() =>
                    setPreviewIndex((i) => (i - 1 + formRecords.length) % formRecords.length)
                  }
                  aria-label="Previous participant"
                  className="w-9 h-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <div className="min-w-0 flex-1">
                  {formRecords.length > 0 ? (
                    <select
                      aria-label="Preview participant certificate"
                      data-testid="cert-participant-select"
                      value={previewIndex}
                      onChange={(e) => {
                        setStressTestLongName(false);
                        setPreviewIndex(Number(e.target.value));
                      }}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                    >
                      {formRecords.map((rec, idx) => (
                        <option key={rec.id} value={idx}>
                          {idx + 1} / {formRecords.length} —{' '}
                          {resolveParticipantNameForRecord(rec, config, idx)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white flex items-center text-xs text-slate-600 truncate">
                      Sample Preview — {activeParticipantDisplayName}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="cert-next-participant"
                  disabled={formRecords.length <= 1}
                  onClick={() => setPreviewIndex((i) => (i + 1) % formRecords.length)}
                  aria-label="Next participant"
                  className="w-9 h-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 shrink-0"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStressTestLongName((v) => !v)}
                  className={`h-9 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                    stressTestLongName
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Long Name Test
                </button>
                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  {showGuides ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  Guides
                </button>
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => handleDownloadPreview('png')}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingFormat === 'png' ? 'PNG…' : 'PNG'}
                </button>
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => handleDownloadPreview('pdf')}
                  className="h-9 px-2.5 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <FileText className="w-3.5 h-3.5" />
                  {downloadingFormat === 'pdf' ? 'PDF…' : 'PDF'}
                </button>
              </div>
            </div>

            {/* Interactive Canvas Stage */}
            <div className="p-3 sm:p-5 bg-slate-100/80 flex items-center justify-center">
              <div className="w-full max-w-[820px] rounded-lg overflow-hidden shadow-md border border-slate-200 bg-white">
                <canvas
                  ref={canvasRef}
                  tabIndex={0}
                  data-testid="certificate-preview-canvas"
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  onPointerCancel={handleCanvasPointerUp}
                  onKeyDown={handleCanvasKeyDown}
                  aria-label="Interactive certificate preview. Click or drag to position participant name, or use arrow keys to nudge."
                  className={`block w-full h-auto select-none touch-none focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)] ${
                    readOnly ? 'cursor-default' : isDragging ? 'cursor-grabbing' : 'cursor-crosshair'
                  }`}
                />
              </div>
            </div>

            {/* Canvas Footer Hint */}
            <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>
                Click or drag anywhere on the certificate to fine-tune{' '}
                <strong className="text-slate-800">{selectedField?.label}</strong> · Arrow keys nudge
                precisely
              </span>
              <span className="font-mono text-slate-600">
                X {selectedField?.x ?? 50}% · Y {selectedField?.y ?? 50}% · Live{' '}
                {fittedFontSizes[selectedField?.key || 'participantName'] ||
                  selectedField?.fontSize ||
                  64}
                px
              </span>
            </div>
          </div>

          {/* Bulk Generate & Download All Participants Bar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Generate Certificates for All Participants
                </h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Automatically writes each participant&apos;s name into your saved template at full
                  resolution with exact aspect ratio.
                </p>
              </div>
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setBulkScope('all')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                    bulkScope === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All ({formRecords.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBulkScope('verified')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                    bulkScope === 'verified'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Verified ({verifiedFormRecords.length})
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                data-testid="bulk-download-all-pdf-btn"
                disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                onClick={() => handleBulkExport('pdf')}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <FileText className="w-4 h-4 shrink-0" />
                <span>
                  {bulkExporting === 'pdf'
                    ? 'Building PDF…'
                    : `All in 1 PDF (${targetBulkRecords.length})`}
                </span>
              </button>

              <button
                type="button"
                data-testid="bulk-download-pdf-zip-btn"
                disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                onClick={() => handleBulkExport('pdf-zip')}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <FileArchive className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                <span>
                  {bulkExporting === 'pdf-zip' ? 'Zipping PDFs…' : 'Individual PDFs (ZIP)'}
                </span>
              </button>

              <button
                type="button"
                data-testid="bulk-download-png-zip-btn"
                disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                onClick={() => handleBulkExport('png-zip')}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <FolderArchive className="w-4 h-4 text-slate-600 shrink-0" />
                <span>
                  {bulkExporting === 'png-zip' ? 'Zipping PNGs…' : 'Individual PNGs (ZIP)'}
                </span>
              </button>
            </div>

            {bulkProgress && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span className="truncate">
                    Generating: <strong className="text-slate-900">{bulkProgress.currentName || 'Preparing…'}</strong>
                  </span>
                  <span className="font-mono font-semibold shrink-0">
                    {bulkProgress.completed} / {bulkProgress.total}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-[var(--brand-primary)] transition-all duration-150"
                    style={{
                      width: `${Math.round(
                        (bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Typography, Ink Color, Position & Extra Fields */}
        <div className="xl:col-span-4 space-y-4">
          {/* Typography & Placement Inspector */}
          {selectedField && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[var(--brand-primary)]" />
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    {selectedField.label} Style
                  </h4>
                </div>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => updateField(selectedField.key, { x: 50 })}
                  className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline disabled:opacity-45"
                >
                  Center X
                </button>
              </div>

              {/* Primary Ink Color Match */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">
                    Name Text Color
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={config.autoMatchTextColor !== false}
                      onChange={(e) => handleToggleAutoMatchInk(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-[var(--brand-primary)]"
                    />
                    Auto-match certificate ink
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Text ink color"
                    disabled={readOnly}
                    value={selectedField.color || config.detectedPrimaryTextColor || '#10244E'}
                    onChange={(e) => updateField(selectedField.key, { color: e.target.value })}
                    className="w-9 h-9 rounded-lg border border-slate-200 bg-white p-0.5 cursor-pointer shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-mono font-semibold text-slate-900 uppercase">
                      {selectedField.color || config.detectedPrimaryTextColor || '#10244E'}
                    </p>
                    <p className="text-[10px] text-slate-500 truncate">
                      {config.autoMatchTextColor !== false
                        ? 'Matched to your uploaded certificate typography'
                        : 'Custom ink color selected'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Font Family & Weight */}
              <div className="space-y-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Certificate Font
                  </label>
                  <select
                    disabled={readOnly}
                    value={selectedField.fontFamily}
                    onChange={(e) =>
                      updateField(selectedField.key, {
                        fontFamily: e.target.value as CertificateFieldLayout['fontFamily'],
                      })
                    }
                    className="w-full h-10 px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                  >
                    {FONT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Weight
                    </label>
                    <select
                      disabled={readOnly}
                      value={selectedField.fontWeight}
                      onChange={(e) =>
                        updateField(selectedField.key, {
                          fontWeight: e.target.value as CertificateFieldLayout['fontWeight'],
                        })
                      }
                      className="w-full h-10 px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                    >
                      {WEIGHT_OPTIONS.map((w) => (
                        <option key={w.value} value={w.value}>
                          {w.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Alignment
                    </label>
                    <div className="grid grid-cols-3 gap-1 p-1 rounded-xl border border-slate-200 bg-slate-50 h-10">
                      {(
                        [
                          { id: 'left', icon: AlignLeft, label: 'Align left' },
                          { id: 'center', icon: AlignCenter, label: 'Align center' },
                          { id: 'right', icon: AlignRight, label: 'Align right' },
                        ] as const
                      ).map((opt) => {
                        const Icon = opt.icon;
                        const active = selectedField.align === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={readOnly}
                            aria-label={opt.label}
                            onClick={() => updateField(selectedField.key, { align: opt.id })}
                            className={`rounded-lg flex items-center justify-center transition-colors ${
                              active
                                ? 'bg-white text-[var(--brand-primary)] shadow-xs'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Precision Size & Position Sliders */}
              <div className="space-y-3 pt-1">
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="font-semibold text-slate-700">Max Font Size</span>
                    <span className="font-mono text-slate-600">{selectedField.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={18}
                    max={110}
                    step={1}
                    disabled={readOnly}
                    value={selectedField.fontSize}
                    onChange={(e) =>
                      updateField(selectedField.key, { fontSize: Number(e.target.value) })
                    }
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="font-semibold text-slate-700">Max Text Box Width</span>
                    <span className="font-mono text-slate-600">{selectedField.maxWidth}%</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={92}
                    step={1}
                    disabled={readOnly}
                    value={selectedField.maxWidth}
                    onChange={(e) =>
                      updateField(selectedField.key, { maxWidth: Number(e.target.value) })
                    }
                    className="w-full accent-[var(--brand-primary)]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="font-semibold text-slate-700">Horizontal X</span>
                      <span className="font-mono text-slate-600">{selectedField.x}%</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      step={0.5}
                      disabled={readOnly}
                      value={selectedField.x}
                      onChange={(e) =>
                        updateField(selectedField.key, { x: Number(e.target.value) })
                      }
                      className="w-full accent-[var(--brand-primary)]"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="font-semibold text-slate-700">Vertical Y</span>
                      <span className="font-mono text-slate-600">{selectedField.y}%</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      step={0.5}
                      disabled={readOnly}
                      value={selectedField.y}
                      onChange={(e) =>
                        updateField(selectedField.key, { y: Number(e.target.value) })
                      }
                      className="w-full accent-[var(--brand-primary)]"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Printed Text Layers (Name-Only by default; optional fields can be toggled on) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                Printed Fields
              </h4>
              {!isNameOnlyMode && (
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => {
                    onUpdateConfig(buildNameOnlyCertificateConfig(config));
                    setSelectedFieldKey('participantName');
                    onToast('Switched back to clean Name-Only mode.', 'info');
                  }}
                  className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  Name-Only
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              {config.fields.map((field) => {
                const isSelected = field.key === selectedFieldKey;
                const isPrimaryName = field.key === 'participantName';
                return (
                  <div
                    key={field.key}
                    onClick={() => setSelectedFieldKey(field.key)}
                    className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        disabled={readOnly || isPrimaryName}
                        checked={field.enabled}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          updateField(field.key, { enabled: e.target.checked });
                          if (e.target.checked) setSelectedFieldKey(field.key);
                        }}
                        className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                      />
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {field.label}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {field.enabled ? `${field.x}%, ${field.y}%` : 'Off'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Form Field Mapping & Auto-Email Delivery */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <button
              type="button"
              onClick={() => setShowAdvancedMapping((v) => !v)}
              className="w-full flex items-center justify-between text-left"
            >
              <span className="text-xs font-bold uppercase tracking-wider text-slate-800 inline-flex items-center gap-2">
                <Mail className="w-4 h-4 text-[var(--brand-primary)]" />
                Field Mapping &amp; Auto-Email
              </span>
              <span className="text-[11px] font-semibold text-[var(--brand-primary)]">
                {showAdvancedMapping ? 'Hide' : 'Configure'}
              </span>
            </button>

            {showAdvancedMapping && (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Participant Name Form Field
                  </label>
                  <select
                    disabled={readOnly}
                    value={config.nameFieldId}
                    onChange={(e) => onUpdateConfig({ ...config, nameFieldId: e.target.value })}
                    className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
                  >
                    {form.fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Reg / Roll Field
                    </label>
                    <select
                      disabled={readOnly}
                      value={config.regFieldId}
                      onChange={(e) => onUpdateConfig({ ...config, regFieldId: e.target.value })}
                      className="w-full h-9 px-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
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
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Email Field
                    </label>
                    <select
                      disabled={readOnly}
                      value={config.emailFieldId}
                      onChange={(e) => onUpdateConfig({ ...config, emailFieldId: e.target.value })}
                      className="w-full h-9 px-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
                    >
                      <option value="">Auto-detect</option>
                      {form.fields.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={readOnly || !config.enabled}
                    checked={config.autoSendOnSubmit}
                    onChange={(e) =>
                      onUpdateConfig({ ...config, autoSendOnSubmit: e.target.checked })
                    }
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                  />
                  <span className="text-xs text-slate-700 leading-snug">
                    <strong className="text-slate-900">Auto-email certificate</strong> immediately
                    when a participant submits this form
                  </span>
                </label>

                {config.autoSendOnSubmit && (
                  <div className="space-y-2 pt-1">
                    <input
                      type="text"
                      disabled={readOnly}
                      value={config.emailSubject}
                      onChange={(e) => onUpdateConfig({ ...config, emailSubject: e.target.value })}
                      placeholder="Email subject…"
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                    <textarea
                      rows={3}
                      disabled={readOnly}
                      value={config.emailBody}
                      onChange={(e) => onUpdateConfig({ ...config, emailBody: e.target.value })}
                      placeholder="Email body… Use {{Participant Name}}, {{Event Title}}, {{Certificate ID}}"
                      className="w-full p-2.5 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemoveOpen}
        title="Remove Saved Certificate Template?"
        description={`This will remove the uploaded certificate image from "${form.title}" and disable certificate generation for this form until you upload a new template.`}
        confirmLabel="Remove Certificate"
        destructive
        onConfirm={handleRemoveCertificate}
        onCancel={() => setConfirmRemoveOpen(false)}
      />
    </div>
  );
};

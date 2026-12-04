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
  FileSpreadsheet,
  FileText,
  FolderArchive,
  ImagePlus,
  Italic,
  Layers,
  Mail,
  Pipette,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Send,
  ShieldCheck,
  Sliders,
  Stamp,
  Trash2,
  Type,
  Undo2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  CertificateConfig,
  CertificateCustomLayer,
  CertificateFieldKey,
  CertificateFieldLayout,
  CertificateFileNamePattern,
  CertificateFontFamily,
  CertificateTextTransform,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import {
  analyzeUploadedCertificateTemplate,
  applyDetectedTemplateToConfig,
  auditParticipantsForCertificates,
  buildNameOnlyCertificateConfig,
  computeCertificateCanvasSize,
  convertPdfFirstPageToImageDataUrl,
  createDefaultCertificateConfig,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  downloadAllCertificatesPdf,
  downloadAllCertificatesZip,
  downloadBatchCertificatesPdfZip,
  downloadCertificateIssuanceRegisterCsv,
  downloadCertificatePdf,
  downloadCertificatePng,
  encodeCertificateSourceForCloud,
  evaluateNamePlacementClearanceFromPixels,
  findCertificateLayerAtPoint,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  removeCertificateTemplateFromConfig,
  renderCertificateToCanvas,
  resolveParticipantNameForRecord,
  snapCertificateCoordinate,
  type NamePlacementClearance,
} from '../utils/certificateEngine';
import { bindCertificateConfigToForm } from '../utils/certificatePersistence';
import { rgbToHex } from '../utils/brandingEngine';
import { extractRecordEmail } from '../utils/deptLogic';
import { dispatchParticipantCertificate } from '../services/certificateDispatch';
import { ConfirmDialog } from './ConfirmDialog';
import { CertificateGalleryPreview } from './CertificateGalleryPreview';

interface CertificateStudioProps {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  readOnly?: boolean;
  onUpdateConfig: (config: CertificateConfig, targetFormId?: string) => void;
  onPersistCertificateOnline?: (
    formId: string,
    config: CertificateConfig,
    action: 'save' | 'remove'
  ) => Promise<boolean>;
  onUpdateRecord?: (record: FormRecord) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const FONT_OPTIONS: Array<{ value: CertificateFontFamily; label: string }> = [
  { value: '"Cormorant Garamond", Georgia, serif', label: 'Cormorant Garamond (Classic Serif)' },
  { value: '"Playfair Display", Georgia, serif', label: 'Playfair Display (Prestige Serif)' },
  { value: '"Great Vibes", cursive', label: 'Great Vibes (Calligraphy Script)' },
  { value: '"Cinzel", Georgia, serif', label: 'Cinzel (Engraved Roman)' },
  { value: 'Georgia, serif', label: 'Georgia (Traditional Serif)' },
  { value: '"Plus Jakarta Sans", sans-serif', label: 'Plus Jakarta Sans (Modern Sans)' },
  { value: '"DM Sans", sans-serif', label: 'DM Sans (Clean Minimal)' },
  { value: '"JetBrains Mono", monospace', label: 'JetBrains Mono (Monospace ID)' },
];

const WEIGHT_OPTIONS: Array<{ value: CertificateFieldLayout['fontWeight']; label: string }> = [
  { value: '400', label: 'Regular' },
  { value: '600', label: 'SemiBold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'ExtraBold' },
];

const TEXT_TRANSFORM_OPTIONS: Array<{ value: CertificateTextTransform; label: string }> = [
  { value: 'original', label: 'As Is' },
  { value: 'title', label: 'Title Case' },
  { value: 'upper', label: 'UPPER' },
  { value: 'lower', label: 'lower' },
];

const FILENAME_PATTERN_OPTIONS: Array<{ value: CertificateFileNamePattern; label: string; example: string }> = [
  { value: 'name', label: 'Name Only', example: 'ali_khan_certificate.pdf' },
  { value: 'reg_name', label: 'Reg No + Name', example: 'cs2026_01_ali_khan_certificate.pdf' },
  { value: 'index_name', label: 'Index + Name', example: '001_ali_khan_certificate.pdf' },
  { value: 'name_certid', label: 'Name + Cert ID', example: 'ali_khan_cert_cs_2026.pdf' },
];

type StudioPanelTab = 'export' | 'audit' | 'dispatch';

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
  onPersistCertificateOnline,
  onUpdateRecord,
  onToast,
}) => {
  const config = useMemo(() => {
    const raw = form.certificateConfig;
    const ownedRaw =
      raw && (!raw.ownerFormId || raw.ownerFormId === form.id)
        ? raw
        : createDefaultCertificateConfig(form, settings);
    return normalizeCertificateConfig(ownedRaw);
  }, [form, settings]);

  const hasTemplate = hasUploadedCertificateTemplate(config, form.id);

  const formRecords = useMemo(
    () => records.filter((r) => r.formId === form.id),
    [records, form.id]
  );
  const verifiedFormRecords = useMemo(
    () => formRecords.filter((r) => r.status === 'Verified'),
    [formRecords]
  );

  const [selectedLayerId, setSelectedLayerId] = useState<string>('participantName');
  const [studioTab, setStudioTab] = useState<StudioPanelTab>('export');
  const [showGuides, setShowGuides] = useState(true);
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [stressTestLongName, setStressTestLongName] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [fittedFontSizes, setFittedFontSizes] = useState<Record<string, number>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [snapXGuidePct, setSnapXGuidePct] = useState<number | null>(null);
  const [isDragOverDropzone, setIsDragOverDropzone] = useState(false);
  const [analyzingTemplate, setAnalyzingTemplate] = useState(false);
  const [onlineSyncStatus, setOnlineSyncStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    () => (hasTemplate ? 'saved' : 'idle')
  );
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const activeFormIdRef = useRef<string>(form.id);
  const layoutSyncTimerRef = useRef<number | null>(null);
  activeFormIdRef.current = form.id;
  const [downloadingFormat, setDownloadingFormat] = useState<'png' | 'pdf' | null>(null);
  const [bulkScope, setBulkScope] = useState<'all' | 'verified'>('all');
  const [bulkExporting, setBulkExporting] = useState<'pdf' | 'pdf-zip' | 'png-zip' | 'csv' | null>(
    null
  );
  const [bulkProgress, setBulkProgress] = useState<{
    completed: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [sampleBuffer, setSampleBuffer] = useState<CachedSampleBuffer | null>(null);
  const [showAdvancedMapping, setShowAdvancedMapping] = useState(false);

  // Add Custom Layer popover state
  const [addingLayerOpen, setAddingLayerOpen] = useState(false);
  const [newLayerSourceType, setNewLayerSourceType] = useState<'formField' | 'staticText'>(
    'formField'
  );
  const [newLayerFieldId, setNewLayerFieldId] = useState<string>(form.fields[0]?.id || '');
  const [newLayerStaticText, setNewLayerStaticText] = useState<string>('');
  const [newLayerLabel, setNewLayerLabel] = useState<string>('');

  // Undo / Redo history for fearless layout adjustments
  const [undoStack, setUndoStack] = useState<CertificateConfig[]>([]);
  const [redoStack, setRedoStack] = useState<CertificateConfig[]>([]);
  const dragSnapshotPushedRef = useRef(false);

  // Batch Email Dispatch queue state
  const [skipAlreadySent, setSkipAlreadySent] = useState(true);
  const [emailQueueRunning, setEmailQueueRunning] = useState(false);
  const [emailQueueProgress, setEmailQueueProgress] = useState<{
    completed: number;
    total: number;
    sent: number;
    failed: number;
    currentName: string;
    lastError?: string;
  } | null>(null);
  const cancelEmailQueueRef = useRef(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset form-scoped state when switching forms
  useEffect(() => {
    setPreviewIndex((prev) => {
      if (formRecords.length === 0) return 0;
      return Math.min(prev, formRecords.length - 1);
    });
  }, [form.id, formRecords.length]);

  useEffect(() => {
    setSelectedLayerId('participantName');
    setUndoStack([]);
    setRedoStack([]);
    setEyedropperActive(false);
    setSampleBuffer(null);
    setNewLayerFieldId(form.fields[0]?.id || '');
    setOnlineSyncStatus(hasUploadedCertificateTemplate(form.certificateConfig, form.id) ? 'saved' : 'idle');
    return () => {
      if (layoutSyncTimerRef.current !== null) {
        window.clearTimeout(layoutSyncTimerRef.current);
        layoutSyncTimerRef.current = null;
      }
    };
  }, [form.id]);

  const scheduleOnlineLayoutSync = useCallback(
    (targetFormId: string, nextConfig: CertificateConfig, immediate = false) => {
      if (!onPersistCertificateOnline) return;
      if (!hasUploadedCertificateTemplate(nextConfig, targetFormId)) return;
      if (layoutSyncTimerRef.current !== null) {
        window.clearTimeout(layoutSyncTimerRef.current);
        layoutSyncTimerRef.current = null;
      }
      const runSave = async () => {
        if (activeFormIdRef.current === targetFormId) {
          setOnlineSyncStatus('saving');
        }
        const ok = await onPersistCertificateOnline(targetFormId, nextConfig, 'save');
        if (activeFormIdRef.current === targetFormId) {
          setOnlineSyncStatus(ok ? 'saved' : 'error');
        }
      };
      if (immediate) {
        void runSave();
      } else {
        if (activeFormIdRef.current === targetFormId) {
          setOnlineSyncStatus('saving');
        }
        layoutSyncTimerRef.current = window.setTimeout(() => {
          layoutSyncTimerRef.current = null;
          void runSave();
        }, 650);
      }
    },
    [onPersistCertificateOnline]
  );

  const commitConfigChange = useCallback(
    (next: CertificateConfig, recordHistory = true, immediateOnlineSync = false) => {
      const boundNext = bindCertificateConfigToForm(next, form.id);
      if (recordHistory) {
        setUndoStack((prev) => [...prev.slice(-24), config]);
        setRedoStack([]);
      }
      onUpdateConfig(boundNext, form.id);
      scheduleOnlineLayoutSync(form.id, boundNext, immediateOnlineSync);
    },
    [config, form.id, onUpdateConfig, scheduleOnlineLayoutSync]
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0 || readOnly) return;
    const previous = bindCertificateConfigToForm(undoStack[undoStack.length - 1], form.id);
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-24), config]);
    onUpdateConfig(previous, form.id);
    scheduleOnlineLayoutSync(form.id, previous, false);
  }, [undoStack, readOnly, config, form.id, onUpdateConfig, scheduleOnlineLayoutSync]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0 || readOnly) return;
    const next = bindCertificateConfigToForm(redoStack[redoStack.length - 1], form.id);
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-24), config]);
    onUpdateConfig(next, form.id);
    scheduleOnlineLayoutSync(form.id, next, false);
  }, [redoStack, readOnly, config, form.id, onUpdateConfig, scheduleOnlineLayoutSync]);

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

  const participantAudit = useMemo(
    () => auditParticipantsForCertificates({ records: formRecords, config }),
    [formRecords, config]
  );

  const selectedBuiltInField = useMemo(
    () => config.fields.find((f) => f.key === selectedLayerId) || null,
    [config.fields, selectedLayerId]
  );
  const selectedCustomLayer = useMemo(
    () => (config.customLayers || []).find((l) => l.id === selectedLayerId) || null,
    [config.customLayers, selectedLayerId]
  );
  const selectedMediaKind: 'stamp' | 'signature' | null =
    selectedLayerId === 'stamp' || selectedLayerId === 'signature' ? selectedLayerId : null;

  const activeTextLayer = selectedBuiltInField || selectedCustomLayer || config.fields[0];

  const participantNameField =
    config.fields.find((f) => f.key === 'participantName') || config.fields[0];

  const isNameOnlyMode = useMemo(() => {
    const enabledKeys = config.fields.filter((f) => f.enabled).map((f) => f.key);
    const anyCustom = (config.customLayers || []).some((l) => l.enabled);
    const anyMedia = Boolean(config.stampOverlay?.enabled || config.signatureOverlay?.enabled);
    return enabledKeys.length === 1 && enabledKeys[0] === 'participantName' && !anyCustom && !anyMedia;
  }, [config.fields, config.customLayers, config.stampOverlay, config.signatureOverlay]);

  const targetBulkRecords = bulkScope === 'verified' ? verifiedFormRecords : formRecords;

  const inkSwatches = useMemo(() => {
    const list =
      config.detectedInkPalette && config.detectedInkPalette.length > 0
        ? config.detectedInkPalette
        : [config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR];
    return Array.from(new Set(list)).slice(0, 6);
  }, [config.detectedInkPalette, config.detectedPrimaryTextColor]);

  // Populate cached pixel buffer for real-time overlap checking & eyedropper sampling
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
        showBoundingGuides: showGuides && !eyedropperActive,
        activeLayerId: selectedLayerId,
        snapXGuidePct: isDragging ? snapXGuidePct : null,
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
    }, 28);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    hasTemplate,
    form,
    activePreviewRecord,
    settings,
    config,
    showGuides,
    eyedropperActive,
    selectedLayerId,
    isDragging,
    snapXGuidePct,
    stressTestLongName,
  ]);

  const updateBuiltInField = useCallback(
    (
      key: CertificateFieldKey,
      patch: Partial<CertificateFieldLayout>,
      recordHistory = true
    ) => {
      const nextFields = config.fields.map((f) => (f.key === key ? { ...f, ...patch } : f));
      const nextConfig: CertificateConfig = { ...config, fields: nextFields };
      if (key === 'participantName' && patch.color !== undefined) {
        nextConfig.autoMatchTextColor = false;
      }
      commitConfigChange(nextConfig, recordHistory);
    },
    [config, commitConfigChange]
  );

  const updateCustomLayer = useCallback(
    (
      layerId: string,
      patch: Partial<CertificateCustomLayer>,
      recordHistory = true
    ) => {
      const nextLayers = (config.customLayers || []).map((l) =>
        l.id === layerId ? { ...l, ...patch } : l
      );
      commitConfigChange({ ...config, customLayers: nextLayers }, recordHistory);
    },
    [config, commitConfigChange]
  );

  const updateActiveTextLayer = useCallback(
    (
      patch: Partial<CertificateFieldLayout & CertificateCustomLayer>,
      recordHistory = true
    ) => {
      if (selectedBuiltInField) {
        updateBuiltInField(selectedBuiltInField.key, patch, recordHistory);
      } else if (selectedCustomLayer) {
        updateCustomLayer(selectedCustomLayer.id, patch, recordHistory);
      } else {
        updateBuiltInField('participantName', patch, recordHistory);
      }
    },
    [selectedBuiltInField, selectedCustomLayer, updateBuiltInField, updateCustomLayer]
  );

  const updateMediaOverlay = useCallback(
    (
      kind: 'stamp' | 'signature',
      patch: Partial<{ enabled: boolean; x: number; y: number; widthPct: number; opacity: number }>,
      recordHistory = true
    ) => {
      const defaultObj =
        kind === 'stamp'
          ? { enabled: false, x: 22, y: 80, widthPct: 12, opacity: 0.9 }
          : { enabled: false, x: 78, y: 80, widthPct: 16, opacity: 0.92 };
      const current = kind === 'stamp' ? config.stampOverlay || defaultObj : config.signatureOverlay || defaultObj;
      const updated = { ...current, ...patch };
      commitConfigChange(
        kind === 'stamp'
          ? { ...config, stampOverlay: updated }
          : { ...config, signatureOverlay: updated },
        recordHistory
      );
    },
    [config, commitConfigChange]
  );

  const processCertificateFile = async (file: File) => {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImage = file.type.startsWith('image/');

    if (!isImage && !isPdf) {
      onToast('Upload a PNG, JPG, WebP, or PDF certificate template.', 'warning');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      onToast('Certificate file is too large (max 20 MB).', 'warning');
      return;
    }

    // Lock the upload strictly to THIS form so switching forms mid-upload can never leak it
    const targetFormId = form.id;
    const targetFormTitle = form.title;
    const baseConfig = config;

    setAnalyzingTemplate(true);
    setOnlineSyncStatus('saving');
    try {
      let finalDataUrl = '';

      if (isPdf) {
        const rendered = await convertPdfFirstPageToImageDataUrl(file);
        finalDataUrl = rendered.dataUrl;
      } else {
        const rawDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Unable to read image file.'));
          reader.readAsDataURL(file);
        });

        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Could not decode uploaded certificate image.'));
          el.src = rawDataUrl;
        });

        const encoded = encodeCertificateSourceForCloud(img, file.type || 'image/jpeg');
        finalDataUrl = encoded.dataUrl;
      }

      const analysis = await analyzeUploadedCertificateTemplate(
        finalDataUrl,
        DEFAULT_CERT_PRIMARY_TEXT_COLOR
      );

      const updatedConfig = bindCertificateConfigToForm(
        applyDetectedTemplateToConfig(baseConfig, {
          ownerFormId: targetFormId,
          templateDataUrl: finalDataUrl,
          templateFileName: file.name,
          width: analysis.width,
          height: analysis.height,
          primaryInkColor: analysis.primaryInkColor,
          inkPalette: analysis.inkPalette,
          nameSlot: analysis.nameSlot,
        }),
        targetFormId
      );

      if (activeFormIdRef.current === targetFormId) {
        setSampleBuffer({
          src: finalDataUrl,
          width: analysis.sampleWidth,
          height: analysis.sampleHeight,
          rgba: analysis.sampledRgba,
          naturalWidth: analysis.width,
          naturalHeight: analysis.height,
        });
        setSelectedLayerId('participantName');
        setUndoStack((prev) => [...prev.slice(-24), baseConfig]);
        setRedoStack([]);
      }

      onUpdateConfig(updatedConfig, targetFormId);

      let savedOnline = false;
      if (onPersistCertificateOnline) {
        savedOnline = await onPersistCertificateOnline(targetFormId, updatedConfig, 'save');
      }
      if (activeFormIdRef.current === targetFormId) {
        setOnlineSyncStatus(savedOnline ? 'saved' : 'error');
      }

      const methodSummary =
        analysis.nameSlot.method === 'underline'
          ? 'detected name line'
          : analysis.nameSlot.method === 'blank-band'
            ? 'detected blank name area'
            : 'centered canvas area';
      onToast(
        savedOnline
          ? `Certificate saved online exclusively for "${targetFormTitle}" — ${methodSummary}.`
          : `Certificate saved locally for "${targetFormTitle}" — ${methodSummary}.`,
        'success'
      );
    } catch (err) {
      if (activeFormIdRef.current === targetFormId) {
        setOnlineSyncStatus('error');
      }
      onToast(
        err instanceof Error ? err.message : 'Failed to process certificate file.',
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
        inkPalette: analysis.inkPalette,
        nameSlot: analysis.nameSlot,
      });
      setSelectedLayerId('participantName');
      commitConfigChange(updated);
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
    setUndoStack([]);
    setRedoStack([]);
    setOnlineSyncStatus('idle');
    const removed = removeCertificateTemplateFromConfig(config, form.id);
    onUpdateConfig(removed, form.id);
    if (onPersistCertificateOnline) {
      void onPersistCertificateOnline(form.id, removed, 'remove');
    }
    onToast(`Removed certificate template from "${form.title}".`, 'info');
  };

  const sampleColorAtClientPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !sampleBuffer) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normX = Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(0.999, (clientY - rect.top) / rect.height));
    const sx = Math.floor(normX * sampleBuffer.width);
    const sy = Math.floor(normY * sampleBuffer.height);
    const idx = (sy * sampleBuffer.width + sx) * 4;
    const hex = rgbToHex(
      sampleBuffer.rgba[idx],
      sampleBuffer.rgba[idx + 1],
      sampleBuffer.rgba[idx + 2]
    );
    updateActiveTextLayer({ color: hex });
    setEyedropperActive(false);
    onToast(`Sampled ink color ${hex} from your certificate artwork.`, 'success');
  };

  const moveLayerToPointer = (
    layerId: string,
    clientX: number,
    clientY: number,
    recordHistory: boolean
  ) => {
    const canvas = canvasRef.current;
    if (!canvas || readOnly) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;
    const snapped = snapCertificateCoordinate(rawX, rawY, config.detectedNameSlot);
    setSnapXGuidePct(snapped.snapXGuidePct);

    if (layerId === 'stamp' || layerId === 'signature') {
      updateMediaOverlay(layerId, { x: snapped.x, y: snapped.y }, recordHistory);
      return;
    }
    const builtIn = config.fields.find((f) => f.key === layerId);
    if (builtIn) {
      updateBuiltInField(builtIn.key, { x: snapped.x, y: snapped.y }, recordHistory);
      return;
    }
    const custom = (config.customLayers || []).find((l) => l.id === layerId);
    if (custom) {
      updateCustomLayer(custom.id, { x: snapped.x, y: snapped.y }, recordHistory);
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly) return;
    if (eyedropperActive) {
      sampleColorAtClientPoint(e.clientX, e.clientY);
      return;
    }

    const canvas = canvasRef.current;
    let targetLayerId = selectedLayerId;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const xPct = ((e.clientX - rect.left) / rect.width) * 100;
        const yPct = ((e.clientY - rect.top) / rect.height) * 100;
        const hit = findCertificateLayerAtPoint(xPct, yPct, config);
        if (hit) {
          targetLayerId = hit;
          setSelectedLayerId(hit);
        }
      }
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    dragSnapshotPushedRef.current = true;
    moveLayerToPointer(targetLayerId, e.clientX, e.clientY, true);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDragging || readOnly || eyedropperActive) return;
    moveLayerToPointer(selectedLayerId, e.clientX, e.clientY, false);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDragging) {
      setIsDragging(false);
      setSnapXGuidePct(null);
      dragSnapshotPushedRef.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (readOnly) return;
    const step = e.shiftKey ? 2 : 0.5;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else return;

    e.preventDefault();
    if (selectedMediaKind) {
      const cur =
        selectedMediaKind === 'stamp' ? config.stampOverlay : config.signatureOverlay;
      if (!cur) return;
      updateMediaOverlay(selectedMediaKind, {
        x: Math.max(5, Math.min(95, Math.round((cur.x + dx) * 10) / 10)),
        y: Math.max(5, Math.min(95, Math.round((cur.y + dy) * 10) / 10)),
      });
      return;
    }

    if (activeTextLayer) {
      updateActiveTextLayer({
        x: Math.max(5, Math.min(95, Math.round((activeTextLayer.x + dx) * 10) / 10)),
        y: Math.max(5, Math.min(95, Math.round((activeTextLayer.y + dy) * 10) / 10)),
      });
    }
  };

  const handleAddCustomLayer = () => {
    if (readOnly) return;
    const chosenField = form.fields.find((f) => f.id === newLayerFieldId);
    if (newLayerSourceType === 'formField' && !chosenField) {
      onToast('Select a form field first.', 'warning');
      return;
    }
    if (newLayerSourceType === 'staticText' && !newLayerStaticText.trim()) {
      onToast('Enter the text to place on the certificate.', 'warning');
      return;
    }

    const existingCount = (config.customLayers || []).length;
    const layerId = `custom-${Date.now().toString(36)}`;
    const defaultLabel =
      newLayerLabel.trim() ||
      (newLayerSourceType === 'formField' ? chosenField!.label : newLayerStaticText.trim().slice(0, 26));

    const newLayer: CertificateCustomLayer = {
      id: layerId,
      label: defaultLabel,
      sourceType: newLayerSourceType,
      formFieldId: newLayerSourceType === 'formField' ? chosenField!.id : undefined,
      staticText: newLayerSourceType === 'staticText' ? newLayerStaticText.trim() : undefined,
      enabled: true,
      x: participantNameField?.x || 50,
      y: Math.min(88, Math.round(((participantNameField?.y || 50) + 10 + existingCount * 6) * 10) / 10),
      maxWidth: 56,
      fontSize: 30,
      fontFamily: '"Plus Jakarta Sans", sans-serif',
      fontWeight: '600',
      color: config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR,
      align: 'center',
    };

    commitConfigChange({
      ...config,
      customLayers: [...(config.customLayers || []), newLayer],
    });
    setSelectedLayerId(layerId);
    setAddingLayerOpen(false);
    setNewLayerLabel('');
    setNewLayerStaticText('');
    onToast(`Added "${defaultLabel}" layer — drag it anywhere on the certificate.`, 'success');
  };

  const handleDeleteCustomLayer = (layerId: string) => {
    if (readOnly) return;
    commitConfigChange({
      ...config,
      customLayers: (config.customLayers || []).filter((l) => l.id !== layerId),
    });
    if (selectedLayerId === layerId) {
      setSelectedLayerId('participantName');
    }
    onToast('Removed custom layer.', 'info');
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

  const handleBulkExport = async (mode: 'pdf' | 'pdf-zip' | 'png-zip' | 'csv') => {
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
      if (mode === 'csv') {
        const fileName = await downloadCertificateIssuanceRegisterCsv({
          form,
          records: targetBulkRecords,
          config,
          settings,
          origin: window.location.origin,
        });
        onToast(`Exported Certificate Issuance Register: ${fileName}`, 'success');
      } else if (mode === 'pdf') {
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

  const handleBatchEmailDispatch = async (onlyFailed = false) => {
    if (readOnly) return;
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const candidates = targetBulkRecords.filter((rec) => {
      const configuredEmail = config.emailFieldId ? String(rec.data[config.emailFieldId] || '').trim() : '';
      const email = (
        (emailRe.test(configuredEmail) ? configuredEmail : '') ||
        extractRecordEmail(rec)
      ).trim();
      if (!email || !emailRe.test(email)) return false;
      if (onlyFailed) return rec.certificateStatus === 'Failed';
      if (skipAlreadySent && rec.certificateStatus === 'Sent') return false;
      return true;
    });

    if (candidates.length === 0) {
      onToast(
        onlyFailed
          ? 'No failed certificate deliveries to retry.'
          : 'No eligible participants with valid emails waiting to be sent.',
        'info'
      );
      return;
    }

    cancelEmailQueueRef.current = false;
    setEmailQueueRunning(true);
    let sent = 0;
    let failed = 0;
    let lastError: string | undefined;

    setEmailQueueProgress({
      completed: 0,
      total: candidates.length,
      sent: 0,
      failed: 0,
      currentName: resolveParticipantNameForRecord(candidates[0], config, 0),
    });

    const formWithLatestConfig: DeptForm = { ...form, certificateConfig: config };

    for (let i = 0; i < candidates.length; i += 1) {
      if (cancelEmailQueueRef.current) break;
      const rec = candidates[i];
      const name = resolveParticipantNameForRecord(rec, config, i);
      setEmailQueueProgress({
        completed: i,
        total: candidates.length,
        sent,
        failed,
        currentName: name,
        lastError,
      });

      const res = await dispatchParticipantCertificate({
        form: formWithLatestConfig,
        record: rec,
        settings,
        origin: window.location.origin,
      });

      if (res.status === 'Sent') {
        sent += 1;
        onUpdateRecord?.({
          ...rec,
          certificateStatus: 'Sent',
          certificateId: res.certificateId,
          certificateSentAt: new Date().toISOString(),
          certificateError: undefined,
        });
      } else {
        failed += 1;
        lastError = res.error;
        onUpdateRecord?.({
          ...rec,
          certificateStatus: 'Failed',
          certificateId: res.certificateId,
          certificateError: res.error,
        });
        // Stop early if no email connector is active so we don't spam 100 identical errors
        if (res.error?.toLowerCase().includes('no email connector active')) {
          setEmailQueueProgress({
            completed: i + 1,
            total: candidates.length,
            sent,
            failed,
            currentName: name,
            lastError: res.error,
          });
          onToast(res.error, 'warning');
          setEmailQueueRunning(false);
          return;
        }
      }

      setEmailQueueProgress({
        completed: i + 1,
        total: candidates.length,
        sent,
        failed,
        currentName: name,
        lastError,
      });

      // Gentle throttle between sends for deliverability
      await new Promise((r) => window.setTimeout(r, 320));
    }

    setEmailQueueRunning(false);
    if (cancelEmailQueueRef.current) {
      onToast(`Dispatch paused — ${sent} sent, ${failed} failed.`, 'info');
    } else if (failed === 0) {
      onToast(`Successfully emailed certificates to all ${sent} participant(s).`, 'success');
    } else {
      onToast(`Dispatch finished: ${sent} sent, ${failed} failed.`, 'warning');
    }
  };

  const handleToggleAutoMatchInk = async (enabled: boolean) => {
    if (!enabled) {
      commitConfigChange({ ...config, autoMatchTextColor: false });
      return;
    }
    setAnalyzingTemplate(true);
    try {
      const analysis = await analyzeUploadedCertificateTemplate(
        config.templateDataUrl,
        DEFAULT_CERT_PRIMARY_TEXT_COLOR
      );
      commitConfigChange(
        normalizeCertificateConfig(
          {
            ...config,
            autoMatchTextColor: true,
            detectedPrimaryTextColor: analysis.primaryInkColor,
            detectedInkPalette: analysis.inkPalette,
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
      accept="image/png,image/jpeg,image/webp,application/pdf"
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
            Upload Your Certificate Template
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 mt-1.5 max-w-xl mx-auto leading-relaxed">
            Upload your custom blank certificate artwork (<strong>PNG, JPG, WebP, or PDF</strong>).
            It saves specifically for{' '}
            <span className="font-semibold text-slate-900">{form.title}</span>, automatically
            detects the blank name zone, extracts matching ink colors, and applies to{' '}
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
              {analyzingTemplate ? 'Analyzing Template…' : 'Upload Certificate (Image or PDF)'}
            </button>
          </div>

          <p className="text-[11px] text-slate-500 mt-3">
            Drag &amp; drop a Canva, Illustrator, or PowerPoint export · Landscape &amp; portrait supported (PNG, JPG, WebP, PDF)
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <ScanSearch className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Smart Blank-Zone &amp; Ink Detection
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Locates the printed name line or blank band automatically, extracts your artwork&apos;s
              ink palette, and includes an on-canvas eyedropper.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <Layers className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Dynamic Layers &amp; Title-Case Auto-Fit
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Starts in clean Name-Only mode with calligraphy &amp; serif fonts, auto-fixes messy
              student casing, and lets you place any form field, stamp, or signature.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-xs">
              <Users className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              Pre-Flight Audit, Gallery &amp; Bulk Export
            </div>
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              Check longest names &amp; missing emails before export, inspect a live multi-participant
              gallery, and download 1-click PDF, ZIP, or CSV Issuance Register.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // STATE 2: NEXT-LEVEL UPLOADED CERTIFICATE STUDIO
  // ============================================================================
  const detectedSlot = config.detectedNameSlot;
  const detectionLabel =
    detectedSlot?.method === 'underline'
      ? `Auto-detected name line at ${detectedSlot.lineY ?? detectedSlot.y}%`
      : detectedSlot?.method === 'blank-band'
        ? `Auto-detected blank zone (${detectedSlot.bandTopPct ?? ''}–${detectedSlot.bandBottomPct ?? ''}%)`
        : 'Custom placement active';

  const activeLayerCount =
    config.fields.filter((f) => f.enabled).length +
    (config.customLayers || []).filter((l) => l.enabled).length +
    (config.stampOverlay?.enabled ? 1 : 0) +
    (config.signatureOverlay?.enabled ? 1 : 0);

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
            {onlineSyncStatus === 'saving' ? (
              <span
                data-testid="certificate-online-status"
                className="text-[11px] font-medium text-sky-700 inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                Saving online…
              </span>
            ) : onlineSyncStatus === 'error' ? (
              <button
                type="button"
                data-testid="certificate-online-status"
                onClick={() => scheduleOnlineLayoutSync(form.id, config, true)}
                className="text-[11px] font-medium text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 underline underline-offset-2"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Saved locally · Retry online sync
              </button>
            ) : (
              <span
                data-testid="certificate-online-status"
                className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Saved online · Private to this form
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 font-mono-tabular">
            {config.templateWidth && config.templateHeight
              ? `${config.templateWidth} × ${config.templateHeight} px · `
              : ''}
            {formRecords.length} participant{formRecords.length === 1 ? '' : 's'} ·{' '}
            {isNameOnlyMode ? 'Clean Name-Only Mode' : `${activeLayerCount} active layers`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white overflow-hidden">
            <button
              type="button"
              disabled={readOnly || undoStack.length === 0}
              onClick={handleUndo}
              data-testid="cert-undo-btn"
              title="Undo layout change"
              aria-label="Undo layout change"
              className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-50 disabled:opacity-35 transition-colors"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <span className="w-px h-5 bg-slate-200" aria-hidden="true" />
            <button
              type="button"
              disabled={readOnly || redoStack.length === 0}
              onClick={handleRedo}
              data-testid="cert-redo-btn"
              title="Redo layout change"
              aria-label="Redo layout change"
              className="w-9 h-9 flex items-center justify-center text-slate-700 hover:bg-slate-50 disabled:opacity-35 transition-colors"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={readOnly || analyzingTemplate}
            onClick={() => fileInputRef.current?.click()}
            data-testid="certificate-replace-btn"
            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Replace
          </button>

          <button
            type="button"
            disabled={readOnly || analyzingTemplate}
            onClick={handleReDetectNameSlot}
            data-testid="certificate-redetect-btn"
            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <ScanSearch className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
            {analyzingTemplate ? 'Detecting…' : 'Auto-Snap'}
          </button>

          <button
            type="button"
            disabled={readOnly}
            onClick={() => setConfirmRemoveOpen(true)}
            data-testid="certificate-remove-btn"
            className="min-h-[38px] px-3 rounded-xl border border-red-200 bg-red-50/50 hover:bg-red-50 disabled:opacity-45 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Remove
          </button>

          <label className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/80 inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={config.enabled}
              onChange={(e) => commitConfigChange({ ...config, enabled: e.target.checked })}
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
        {/* LEFT COLUMN: Interactive Stage + Tabbed Export / Audit / Dispatch */}
        <div className="xl:col-span-8 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            {/* Live Participant Switcher & Stage Toolbar */}
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  data-testid="cert-prev-participant"
                  disabled={formRecords.length <= 1}
                  onClick={() => {
                    setStressTestLongName(false);
                    setPreviewIndex((i) => (i - 1 + formRecords.length) % formRecords.length);
                  }}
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
                  onClick={() => {
                    setStressTestLongName(false);
                    setPreviewIndex((i) => (i + 1) % formRecords.length);
                  }}
                  aria-label="Next participant"
                  className="w-9 h-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 shrink-0"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={readOnly || !sampleBuffer}
                  data-testid="cert-eyedropper-btn"
                  onClick={() => setEyedropperActive((v) => !v)}
                  title="Sample exact ink color directly from your uploaded certificate"
                  className={`h-9 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                    eyedropperActive
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5" />
                  {eyedropperActive ? 'Click Artwork…' : 'Pick Ink'}
                </button>
                <button
                  type="button"
                  onClick={() => setStressTestLongName((v) => !v)}
                  className={`h-9 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    stressTestLongName
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Long Name
                </button>
                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  {showGuides ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  Guides
                </button>
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => handleDownloadPreview('png')}
                  className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingFormat === 'png' ? 'PNG…' : 'PNG'}
                </button>
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => handleDownloadPreview('pdf')}
                  className="h-9 px-2.5 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  {downloadingFormat === 'pdf' ? 'PDF…' : 'PDF'}
                </button>
              </div>
            </div>

            {eyedropperActive && (
              <div className="px-4 py-2 bg-[var(--brand-soft-bg)] border-b border-[var(--brand-border)] text-[11px] font-medium text-[var(--brand-text-on-soft)] flex items-center justify-between gap-2">
                <span>
                  Eyedropper active — click any printed heading, border, or gold accent on your
                  certificate to sample its exact ink color.
                </span>
                <button
                  type="button"
                  onClick={() => setEyedropperActive(false)}
                  className="font-semibold underline shrink-0"
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Interactive Canvas Stage */}
            <div className="p-3 sm:p-5 bg-studio-mat flex items-center justify-center">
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
                  aria-label="Interactive certificate preview. Click any layer to select and drag, or use arrow keys to nudge."
                  className={`block w-full h-auto select-none touch-none focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)] ${
                    readOnly
                      ? 'cursor-default'
                      : eyedropperActive
                        ? 'cursor-crosshair'
                        : isDragging
                          ? 'cursor-grabbing'
                          : 'cursor-grab'
                  }`}
                />
              </div>
            </div>

            {/* Canvas Footer Hint */}
            <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>
                Drag any layer directly on the certificate · Magnetic center snap active · Arrow
                keys nudge precisely
              </span>
              <span className="font-mono-tabular text-slate-600">
                {selectedMediaKind
                  ? `${selectedMediaKind === 'stamp' ? 'Stamp' : 'Signature'} · X ${
                      (selectedMediaKind === 'stamp'
                        ? config.stampOverlay?.x
                        : config.signatureOverlay?.x) ?? 50
                    }% · Y ${
                      (selectedMediaKind === 'stamp'
                        ? config.stampOverlay?.y
                        : config.signatureOverlay?.y) ?? 80
                    }%`
                  : `X ${activeTextLayer?.x ?? 50}% · Y ${activeTextLayer?.y ?? 50}% · Live ${
                      fittedFontSizes[selectedLayerId] || activeTextLayer?.fontSize || 64
                    }px`}
              </span>
            </div>
          </div>

          {/* Bottom Tabbed Command Panel: Batch Export | Pre-Flight Audit & Gallery | Batch Email Dispatch */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 pt-3 pb-0 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/50">
              <div className="flex items-center gap-1" role="tablist" aria-label="Certificate tools">
                {(
                  [
                    { id: 'export', label: 'Batch Export & Register', icon: FileArchive },
                    { id: 'audit', label: 'Pre-Flight Audit & Gallery', icon: ShieldCheck },
                    { id: 'dispatch', label: 'Batch Email Queue', icon: Send },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = studioTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`cert-studio-tab-${t.id}`}
                      onClick={() => setStudioTab(t.id)}
                      className={`px-3 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap -mb-px ${
                        active
                          ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
                          : 'border-transparent text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              <div className="pb-2 inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setBulkScope('all')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    bulkScope === 'all'
                      ? 'bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All ({formRecords.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBulkScope('verified')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    bulkScope === 'verified'
                      ? 'bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Verified ({verifiedFormRecords.length})
                </button>
              </div>
            </div>

            {/* SUB-TAB 1: BATCH EXPORT & ISSUANCE REGISTER */}
            {studioTab === 'export' && (
              <div className="p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <p className="text-xs font-bold text-slate-900">
                      Generate Certificates for {targetBulkRecords.length} Participant
                      {targetBulkRecords.length === 1 ? '' : 's'}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Full-resolution, exact aspect-ratio exports with zero distortion and unique
                      deduplicated filenames.
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label
                      htmlFor="cert-filename-pattern"
                      className="text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                    >
                      ZIP File Names:
                    </label>
                    <select
                      id="cert-filename-pattern"
                      data-testid="cert-filename-pattern-select"
                      disabled={readOnly}
                      value={config.fileNamePattern || 'name'}
                      onChange={(e) =>
                        commitConfigChange({
                          ...config,
                          fileNamePattern: e.target.value as CertificateFileNamePattern,
                        })
                      }
                      className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-800"
                    >
                      {FILENAME_PATTERN_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label} ({opt.example})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <button
                    type="button"
                    data-testid="bulk-download-all-pdf-btn"
                    disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                    onClick={() => handleBulkExport('pdf')}
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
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
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <FileArchive className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                    <span>{bulkExporting === 'pdf-zip' ? 'Zipping…' : 'PDFs (ZIP)'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="bulk-download-png-zip-btn"
                    disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                    onClick={() => handleBulkExport('png-zip')}
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <FolderArchive className="w-4 h-4 text-slate-600 shrink-0" />
                    <span>{bulkExporting === 'png-zip' ? 'Zipping…' : 'PNGs (ZIP)'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="bulk-download-register-csv-btn"
                    disabled={bulkExporting !== null || targetBulkRecords.length === 0}
                    onClick={() => handleBulkExport('csv')}
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Issuance Register</span>
                  </button>
                </div>

                {bulkProgress && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-[11px] text-slate-600">
                      <span className="truncate">
                        Generating:{' '}
                        <strong className="text-slate-900">
                          {bulkProgress.currentName || 'Preparing…'}
                        </strong>
                      </span>
                      <span className="font-mono-tabular font-semibold shrink-0">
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
            )}

            {/* SUB-TAB 2: PRE-FLIGHT QUALITY AUDIT & MULTI-PARTICIPANT GALLERY */}
            {studioTab === 'audit' && (
              <div className="p-4 space-y-4" data-testid="cert-audit-panel">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <p className="text-[11px] text-slate-500">Total Participants</p>
                    <p className="text-lg font-bold font-mono-tabular text-slate-900 mt-0.5">
                      {participantAudit.total}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {participantAudit.verifiedCount} verified
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <p className="text-[11px] text-slate-500">Email Coverage</p>
                    <p className="text-lg font-bold font-mono-tabular text-slate-900 mt-0.5">
                      {participantAudit.validEmailCount} / {participantAudit.total}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {participantAudit.missingEmailCount} missing email
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <p className="text-[11px] text-slate-500">Delivery Status</p>
                    <p className="text-lg font-bold font-mono-tabular text-emerald-700 mt-0.5">
                      {participantAudit.sentCount} Sent
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {participantAudit.pendingCount} pending · {participantAudit.failedCount} failed
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                    <p className="text-[11px] text-slate-500">Name Data Hygiene</p>
                    <p className="text-lg font-bold font-mono-tabular text-slate-900 mt-0.5">
                      {participantAudit.missingNameIndices.length === 0 ? 'Clean' : `${participantAudit.missingNameIndices.length} Empty`}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {participantAudit.duplicateNameCount} dup · {participantAudit.inconsistentCaseCount} case fixable
                    </p>
                  </div>
                </div>

                {/* Actionable Pre-Flight Suggestions */}
                <div className="flex flex-wrap items-center gap-2">
                  {participantAudit.longestName && (
                    <button
                      type="button"
                      data-testid="cert-jump-longest-name-btn"
                      onClick={() => {
                        setStressTestLongName(false);
                        setPreviewIndex(participantAudit.longestName!.index);
                        onToast(
                          `Previewing longest participant name (${participantAudit.longestName!.length} chars): ${participantAudit.longestName!.name}`,
                          'info'
                        );
                      }}
                      className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
                    >
                      <Type className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                      Preview Longest: &ldquo;{participantAudit.longestName.name.slice(0, 26)}
                      {participantAudit.longestName.name.length > 26 ? '…' : ''}&rdquo; (
                      {participantAudit.longestName.length} chars)
                    </button>
                  )}

                  {participantAudit.inconsistentCaseCount > 0 &&
                    participantNameField?.textTransform !== 'title' &&
                    !readOnly && (
                      <button
                        type="button"
                        data-testid="cert-apply-title-case-btn"
                        onClick={() => {
                          updateBuiltInField('participantName', { textTransform: 'title' });
                          onToast(
                            `Applied smart Title Case to clean up ${participantAudit.inconsistentCaseCount} participant name(s).`,
                            'success'
                          );
                        }}
                        className="min-h-[36px] px-3 rounded-xl border border-amber-200 bg-amber-50/70 hover:bg-amber-50 text-xs font-semibold text-amber-900 inline-flex items-center gap-1.5"
                      >
                        Fix {participantAudit.inconsistentCaseCount} Lowercase / ALL-CAPS Names
                        (Title Case)
                      </button>
                    )}
                </div>

                {/* Live Multi-Participant Thumbnail Gallery */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-900">
                      Live Multi-Participant Visual Check
                    </p>
                    <span className="text-[11px] text-slate-500">
                      Click any certificate to inspect on main canvas
                    </span>
                  </div>
                  <CertificateGalleryPreview
                    form={form}
                    records={formRecords}
                    settings={settings}
                    config={config}
                    activeIndex={previewIndex}
                    onSelectIndex={(idx) => {
                      setStressTestLongName(false);
                      setPreviewIndex(idx);
                    }}
                  />
                </div>
              </div>
            )}

            {/* SUB-TAB 3: BATCH EMAIL DISPATCH QUEUE */}
            {studioTab === 'dispatch' && (
              <div className="p-4 space-y-4" data-testid="cert-dispatch-panel">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900">
                      Send Personalized Certificates (PDF + PNG) via Connected Email
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {participantAudit.validEmailCount} participant(s) have valid email addresses ·{' '}
                      {participantAudit.sentCount} already sent · {participantAudit.failedCount}{' '}
                      failed
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      disabled={emailQueueRunning}
                      checked={skipAlreadySent}
                      onChange={(e) => setSkipAlreadySent(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                    />
                    Skip already sent
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  <div>
                    <label
                      htmlFor="cert-dispatch-subject"
                      className="block text-[11px] font-semibold text-slate-700 mb-1"
                    >
                      Email Subject
                    </label>
                    <input
                      id="cert-dispatch-subject"
                      type="text"
                      disabled={readOnly || emailQueueRunning}
                      value={config.emailSubject}
                      onChange={(e) =>
                        commitConfigChange({ ...config, emailSubject: e.target.value }, false)
                      }
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="cert-dispatch-body"
                      className="block text-[11px] font-semibold text-slate-700 mb-1"
                    >
                      Email Message (supports {'{{Participant Name}}'}, {'{{Event Title}}'},{' '}
                      {'{{Certificate ID}}'})
                    </label>
                    <textarea
                      id="cert-dispatch-body"
                      rows={3}
                      disabled={readOnly || emailQueueRunning}
                      value={config.emailBody}
                      onChange={(e) =>
                        commitConfigChange({ ...config, emailBody: e.target.value }, false)
                      }
                      className="w-full p-2.5 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={readOnly || emailQueueRunning || targetBulkRecords.length === 0}
                    onClick={() => void handleBatchEmailDispatch(false)}
                    data-testid="cert-batch-email-send-btn"
                    className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {emailQueueRunning
                      ? 'Sending Queue…'
                      : `Email Certificates (${targetBulkRecords.length})`}
                  </button>

                  {participantAudit.failedCount > 0 && !emailQueueRunning && (
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => void handleBatchEmailDispatch(true)}
                      className="min-h-[40px] px-3.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100/70 text-amber-900 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Failed ({participantAudit.failedCount})
                    </button>
                  )}

                  {emailQueueRunning && (
                    <button
                      type="button"
                      onClick={() => {
                        cancelEmailQueueRef.current = true;
                      }}
                      className="min-h-[40px] px-3.5 rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      Pause Queue
                    </button>
                  )}
                </div>

                {emailQueueProgress && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-700 truncate">
                        Dispatching: <strong>{emailQueueProgress.currentName}</strong>
                      </span>
                      <span className="font-mono-tabular font-semibold text-slate-800 shrink-0">
                        {emailQueueProgress.completed} / {emailQueueProgress.total} ·{' '}
                        <span className="text-emerald-700">{emailQueueProgress.sent} sent</span>
                        {emailQueueProgress.failed > 0 && (
                          <span className="text-red-600">
                            {' '}
                            · {emailQueueProgress.failed} failed
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full bg-[var(--brand-primary)] transition-all duration-150"
                        style={{
                          width: `${Math.round(
                            (emailQueueProgress.completed / Math.max(1, emailQueueProgress.total)) *
                              100
                          )}%`,
                        }}
                      />
                    </div>
                    {emailQueueProgress.lastError && (
                      <p className="text-[11px] text-amber-800">{emailQueueProgress.lastError}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Typography Inspector + Dynamic Layers + Field Mapping */}
        <div className="xl:col-span-4 space-y-4">
          {/* Selected Media Overlay Inspector (Stamp / Signature) */}
          {selectedMediaKind ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Stamp className="w-4 h-4 text-[var(--brand-primary)]" />
                  <h4 className="text-xs font-bold text-slate-900">
                    {selectedMediaKind === 'stamp' ? 'Official Stamp' : 'Authorized Signature'} Style
                  </h4>
                </div>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => updateMediaOverlay(selectedMediaKind, { x: 50 })}
                  className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  Center X
                </button>
              </div>

              {(() => {
                const media =
                  selectedMediaKind === 'stamp'
                    ? config.stampOverlay || { enabled: false, x: 22, y: 80, widthPct: 12, opacity: 0.9 }
                    : config.signatureOverlay || {
                        enabled: false,
                        x: 78,
                        y: 80,
                        widthPct: 16,
                        opacity: 0.92,
                      };
                return (
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Width</span>
                        <span className="font-mono-tabular text-slate-600">{media.widthPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={32}
                        step={0.5}
                        disabled={readOnly}
                        value={media.widthPct}
                        onChange={(e) =>
                          updateMediaOverlay(selectedMediaKind, { widthPct: Number(e.target.value) })
                        }
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Opacity</span>
                        <span className="font-mono-tabular text-slate-600">
                          {Math.round((media.opacity ?? 0.92) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={20}
                        max={100}
                        step={2}
                        disabled={readOnly}
                        value={Math.round((media.opacity ?? 0.92) * 100)}
                        onChange={(e) =>
                          updateMediaOverlay(selectedMediaKind, {
                            opacity: Number(e.target.value) / 100,
                          })
                        }
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="flex items-center justify-between text-[11px] mb-1">
                          <span className="font-semibold text-slate-700">Horizontal X</span>
                          <span className="font-mono-tabular text-slate-600">{media.x}%</span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          step={0.5}
                          disabled={readOnly}
                          value={media.x}
                          onChange={(e) =>
                            updateMediaOverlay(selectedMediaKind, { x: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--brand-primary)]"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between text-[11px] mb-1">
                          <span className="font-semibold text-slate-700">Vertical Y</span>
                          <span className="font-mono-tabular text-slate-600">{media.y}%</span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          step={0.5}
                          disabled={readOnly}
                          value={media.y}
                          onChange={(e) =>
                            updateMediaOverlay(selectedMediaKind, { y: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--brand-primary)]"
                        />
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            /* Selected Text Layer Typography & Placement Inspector */
            activeTextLayer && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sliders className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                    <h4 className="text-xs font-bold text-slate-900 truncate">
                      {activeTextLayer.label} Style
                    </h4>
                  </div>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => updateActiveTextLayer({ x: 50 })}
                    className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline disabled:opacity-45 shrink-0"
                  >
                    Center X
                  </button>
                </div>

                {/* Ink Color + Extracted Swatches from Uploaded Certificate */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700">Text Ink Color</span>
                    {selectedBuiltInField?.key === 'participantName' && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={config.autoMatchTextColor !== false}
                          onChange={(e) => handleToggleAutoMatchInk(e.target.checked)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-[var(--brand-primary)]"
                        />
                        Auto-match ink
                      </label>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Text ink color"
                      disabled={readOnly}
                      value={
                        activeTextLayer.color ||
                        config.detectedPrimaryTextColor ||
                        DEFAULT_CERT_PRIMARY_TEXT_COLOR
                      }
                      onChange={(e) => updateActiveTextLayer({ color: e.target.value })}
                      className="w-9 h-9 rounded-lg border border-slate-200 bg-white p-0.5 cursor-pointer shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-mono-tabular font-semibold text-slate-900 uppercase">
                        {activeTextLayer.color ||
                          config.detectedPrimaryTextColor ||
                          DEFAULT_CERT_PRIMARY_TEXT_COLOR}
                      </p>
                      <p className="text-[10px] text-slate-500 truncate">
                        Extracted swatches from your artwork
                      </p>
                    </div>
                  </div>

                  {/* Extracted Swatches */}
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    {inkSwatches.map((hex) => {
                      const active =
                        (activeTextLayer.color || '').toLowerCase() === hex.toLowerCase();
                      return (
                        <button
                          key={hex}
                          type="button"
                          disabled={readOnly}
                          onClick={() => updateActiveTextLayer({ color: hex })}
                          title={`Use extracted ink ${hex}`}
                          aria-label={`Select ink color ${hex}`}
                          className={`w-6 h-6 rounded-full border transition-transform ${
                            active
                              ? 'ring-2 ring-[var(--brand-primary)] ring-offset-1 scale-105 border-white'
                              : 'border-slate-300 hover:scale-105'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      );
                    })}
                    <button
                      type="button"
                      disabled={readOnly || !sampleBuffer}
                      onClick={() => setEyedropperActive((v) => !v)}
                      title="Pick color from certificate"
                      className={`h-6 px-2 rounded-full border text-[10px] font-semibold inline-flex items-center gap-1 transition-colors ${
                        eyedropperActive
                          ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Pipette className="w-3 h-3" />
                      Pick
                    </button>
                  </div>
                </div>

                {/* Font Family, Weight, Italic & Alignment */}
                <div className="space-y-2.5">
                  <div>
                    <label
                      htmlFor="cert-font-select"
                      className="block text-[11px] font-semibold text-slate-700 mb-1"
                    >
                      Certificate Font
                    </label>
                    <select
                      id="cert-font-select"
                      data-testid="cert-font-select"
                      disabled={readOnly}
                      value={activeTextLayer.fontFamily}
                      onChange={(e) =>
                        updateActiveTextLayer({
                          fontFamily: e.target.value as CertificateFontFamily,
                        })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                    >
                      {FONT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-5">
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Weight
                      </label>
                      <select
                        disabled={readOnly}
                        value={activeTextLayer.fontWeight}
                        onChange={(e) =>
                          updateActiveTextLayer({
                            fontWeight: e.target.value as CertificateFieldLayout['fontWeight'],
                          })
                        }
                        className="w-full h-9 px-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-900"
                      >
                        {WEIGHT_OPTIONS.map((w) => (
                          <option key={w.value} value={w.value}>
                            {w.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="col-span-2">
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Italic
                      </label>
                      <button
                        type="button"
                        disabled={readOnly}
                        aria-label="Toggle italic"
                        aria-pressed={Boolean(activeTextLayer.italic)}
                        onClick={() => updateActiveTextLayer({ italic: !activeTextLayer.italic })}
                        className={`w-full h-9 rounded-xl border flex items-center justify-center transition-colors ${
                          activeTextLayer.italic
                            ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-primary)]'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Italic className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="col-span-5">
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Align
                      </label>
                      <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-xl border border-slate-200 bg-slate-50 h-9">
                        {(
                          [
                            { id: 'left', icon: AlignLeft, label: 'Align left' },
                            { id: 'center', icon: AlignCenter, label: 'Align center' },
                            { id: 'right', icon: AlignRight, label: 'Align right' },
                          ] as const
                        ).map((opt) => {
                          const Icon = opt.icon;
                          const active = activeTextLayer.align === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={readOnly}
                              aria-label={opt.label}
                              onClick={() => updateActiveTextLayer({ align: opt.id })}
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

                  {/* Text Case Transform */}
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Name / Text Casing
                    </label>
                    <div
                      className="grid grid-cols-4 gap-1 p-1 rounded-xl border border-slate-200 bg-slate-50"
                      data-testid="cert-text-transform-group"
                    >
                      {TEXT_TRANSFORM_OPTIONS.map((opt) => {
                        const active = (activeTextLayer.textTransform || 'original') === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={readOnly}
                            onClick={() => updateActiveTextLayer({ textTransform: opt.value })}
                            className={`h-7 rounded-lg text-[11px] font-semibold transition-colors ${
                              active
                                ? 'bg-white text-[var(--brand-primary)] shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Static Text / Prefix-Suffix for Custom or Secondary Layers */}
                {selectedCustomLayer?.sourceType === 'staticText' && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Custom Static Text
                    </label>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={selectedCustomLayer.staticText || ''}
                      onChange={(e) =>
                        updateCustomLayer(selectedCustomLayer.id, { staticText: e.target.value })
                      }
                      className="w-full h-9 px-2.5 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                  </div>
                )}

                {selectedLayerId !== 'participantName' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Prefix (optional)
                      </label>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={activeTextLayer.prefix ?? ''}
                        placeholder="e.g. Reg: "
                        onChange={(e) => updateActiveTextLayer({ prefix: e.target.value })}
                        className="w-full h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Suffix (optional)
                      </label>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={activeTextLayer.suffix ?? ''}
                        placeholder="e.g.  2026"
                        onChange={(e) => updateActiveTextLayer({ suffix: e.target.value })}
                        className="w-full h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900"
                      />
                    </div>
                  </div>
                )}

                {/* Precision Size, Tracking & Position Sliders */}
                <div className="space-y-2.5 pt-1">
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="font-semibold text-slate-700">Max Font Size</span>
                      <span className="font-mono-tabular text-slate-600">
                        {activeTextLayer.fontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={16}
                      max={116}
                      step={1}
                      disabled={readOnly}
                      value={activeTextLayer.fontSize}
                      onChange={(e) =>
                        updateActiveTextLayer({ fontSize: Number(e.target.value) })
                      }
                      className="w-full accent-[var(--brand-primary)]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Box Width</span>
                        <span className="font-mono-tabular text-slate-600">
                          {activeTextLayer.maxWidth}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={18}
                        max={92}
                        step={1}
                        disabled={readOnly}
                        value={activeTextLayer.maxWidth}
                        onChange={(e) =>
                          updateActiveTextLayer({ maxWidth: Number(e.target.value) })
                        }
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Letter Space</span>
                        <span className="font-mono-tabular text-slate-600">
                          {activeTextLayer.letterSpacing ?? 0}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-2}
                        max={12}
                        step={0.5}
                        disabled={readOnly}
                        value={activeTextLayer.letterSpacing ?? 0}
                        onChange={(e) =>
                          updateActiveTextLayer({ letterSpacing: Number(e.target.value) })
                        }
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Horizontal X</span>
                        <span className="font-mono-tabular text-slate-600">
                          {activeTextLayer.x}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={95}
                        step={0.5}
                        disabled={readOnly}
                        value={activeTextLayer.x}
                        onChange={(e) => updateActiveTextLayer({ x: Number(e.target.value) })}
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-semibold text-slate-700">Vertical Y</span>
                        <span className="font-mono-tabular text-slate-600">
                          {activeTextLayer.y}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={95}
                        step={0.5}
                        disabled={readOnly}
                        value={activeTextLayer.y}
                        onChange={(e) => updateActiveTextLayer({ y: Number(e.target.value) })}
                        className="w-full accent-[var(--brand-primary)]"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )
          )}

          {/* Printed Text & Custom Dynamic Layers */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Printed Layers
              </h4>
              <div className="flex items-center gap-2">
                {!isNameOnlyMode && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      commitConfigChange(buildNameOnlyCertificateConfig(config));
                      setSelectedLayerId('participantName');
                      onToast('Switched back to clean Name-Only mode.', 'info');
                    }}
                    className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Name-Only
                  </button>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    data-testid="cert-add-layer-btn"
                    onClick={() => setAddingLayerOpen((v) => !v)}
                    className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Layer
                  </button>
                )}
              </div>
            </div>

            {/* Inline Add Custom Dynamic Layer Form */}
            {addingLayerOpen && !readOnly && (
              <div
                data-testid="cert-add-layer-form"
                className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/50 p-3 space-y-2.5"
              >
                <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-white border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setNewLayerSourceType('formField')}
                    className={`h-7 rounded-md text-[11px] font-semibold transition-colors ${
                      newLayerSourceType === 'formField'
                        ? 'bg-[var(--brand-primary)] text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Form Field
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewLayerSourceType('staticText')}
                    className={`h-7 rounded-md text-[11px] font-semibold transition-colors ${
                      newLayerSourceType === 'staticText'
                        ? 'bg-[var(--brand-primary)] text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Static Text
                  </button>
                </div>

                {newLayerSourceType === 'formField' ? (
                  <select
                    aria-label="Choose form field for new layer"
                    value={newLayerFieldId}
                    onChange={(e) => setNewLayerFieldId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900"
                  >
                    {form.fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={newLayerStaticText}
                    onChange={(e) => setNewLayerStaticText(e.target.value)}
                    placeholder="e.g., Winner — 1st Position or 12 Dec 2026"
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900"
                  />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="cert-confirm-add-layer-btn"
                    onClick={handleAddCustomLayer}
                    className="flex-1 h-8 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold"
                  >
                    Place on Certificate
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddingLayerOpen(false)}
                    className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-600"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              {/* Built-in fields */}
              {config.fields.map((field) => {
                const isSelected = field.key === selectedLayerId;
                const isPrimaryName = field.key === 'participantName';
                return (
                  <div
                    key={field.key}
                    onClick={() => setSelectedLayerId(field.key)}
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
                        aria-label={`Enable ${field.label}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          updateBuiltInField(field.key, { enabled: e.target.checked });
                          if (e.target.checked) setSelectedLayerId(field.key);
                        }}
                        className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                      />
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {field.label}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono-tabular text-slate-500 shrink-0">
                      {field.enabled ? `${field.x}%, ${field.y}%` : 'Off'}
                    </span>
                  </div>
                );
              })}

              {/* Custom dynamic layers */}
              {(config.customLayers || []).map((layer) => {
                const isSelected = layer.id === selectedLayerId;
                return (
                  <div
                    key={layer.id}
                    onClick={() => setSelectedLayerId(layer.id)}
                    className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        disabled={readOnly}
                        checked={layer.enabled}
                        aria-label={`Enable ${layer.label}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          updateCustomLayer(layer.id, { enabled: e.target.checked });
                          if (e.target.checked) setSelectedLayerId(layer.id);
                        }}
                        className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                      />
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {layer.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] font-mono-tabular text-slate-500">
                        {layer.enabled ? `${layer.x}%, ${layer.y}%` : 'Off'}
                      </span>
                      {!readOnly && (
                        <button
                          type="button"
                          aria-label={`Delete layer ${layer.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteCustomLayer(layer.id);
                          }}
                          className="p-1 rounded text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Optional Official Stamp & Authorized Signature overlays (when uploaded in Settings) */}
              {(settings.officialStampDataUrl || settings.authorizedSignatureDataUrl) && (
                <div className="pt-1.5 mt-1.5 border-t border-slate-100 space-y-1.5">
                  {settings.officialStampDataUrl && (
                    <div
                      onClick={() => setSelectedLayerId('stamp')}
                      className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        selectedLayerId === 'stamp'
                          ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={Boolean(config.stampOverlay?.enabled)}
                          aria-label="Enable Official Stamp overlay"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            updateMediaOverlay('stamp', { enabled: e.target.checked });
                            if (e.target.checked) setSelectedLayerId('stamp');
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                        />
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          Official Stamp (Settings)
                        </span>
                      </div>
                      <span className="text-[10px] font-mono-tabular text-slate-500 shrink-0">
                        {config.stampOverlay?.enabled ? 'On' : 'Off'}
                      </span>
                    </div>
                  )}

                  {settings.authorizedSignatureDataUrl && (
                    <div
                      onClick={() => setSelectedLayerId('signature')}
                      className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        selectedLayerId === 'signature'
                          ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={Boolean(config.signatureOverlay?.enabled)}
                          aria-label="Enable Authorized Signature overlay"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            updateMediaOverlay('signature', { enabled: e.target.checked });
                            if (e.target.checked) setSelectedLayerId('signature');
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                        />
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          Authorized Signature (Settings)
                        </span>
                      </div>
                      <span className="text-[10px] font-mono-tabular text-slate-500 shrink-0">
                        {config.signatureOverlay?.enabled ? 'On' : 'Off'}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Form Field Mapping & Auto-Email Delivery */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <button
              type="button"
              onClick={() => setShowAdvancedMapping((v) => !v)}
              className="w-full flex items-center justify-between text-left"
            >
              <span className="text-xs font-bold text-slate-900 inline-flex items-center gap-2">
                <Mail className="w-4 h-4 text-[var(--brand-primary)]" />
                Field Mapping &amp; Auto-Send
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
                    onChange={(e) =>
                      commitConfigChange({ ...config, nameFieldId: e.target.value })
                    }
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
                      onChange={(e) =>
                        commitConfigChange({ ...config, regFieldId: e.target.value })
                      }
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
                      onChange={(e) =>
                        commitConfigChange({ ...config, emailFieldId: e.target.value })
                      }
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
                      commitConfigChange({ ...config, autoSendOnSubmit: e.target.checked })
                    }
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[var(--brand-primary)]"
                  />
                  <span className="text-xs text-slate-700 leading-snug">
                    <strong className="text-slate-900">Auto-email certificate</strong> immediately
                    when a participant submits this form
                  </span>
                </label>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemoveOpen}
        title="Remove Saved Certificate Template?"
        description={`This will remove the uploaded certificate artwork from "${form.title}" and disable certificate generation for this form until you upload a new template.`}
        confirmLabel="Remove Certificate"
        destructive
        onConfirm={handleRemoveCertificate}
        onCancel={() => setConfirmRemoveOpen(false)}
      />
    </div>
  );
};

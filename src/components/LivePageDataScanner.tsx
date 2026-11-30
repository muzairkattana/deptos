import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  ScanText,
  StopCircle,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FieldType, FormRecord } from '../types';
import {
  buildFormAndRecordsFromExtractedTable,
  extractTableFromCapturedPage,
  mapExtractedRowsToExistingForm,
  type ExtractedTableDataset,
} from '../utils/documentTableExtractor';

interface LivePageDataScannerProps {
  forms: DeptForm[];
  settings: DeptSettings;
  onCommitNewTable: (form: DeptForm, records: FormRecord[]) => void;
  onAppendToExistingForm: (formId: string, records: FormRecord[]) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const COLUMN_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'date', label: 'Date' },
  { value: 'location', label: 'Venue / Room' },
];

export const LivePageDataScanner: React.FC<LivePageDataScannerProps> = ({
  forms,
  settings,
  onCommitNewTable,
  onAppendToExistingForm,
  onToast,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState<string>('Extracting page table data…');
  const [scanPercent, setScanPercent] = useState<number>(0);
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const [pagesScanned, setPagesScanned] = useState(0);

  const [dataset, setDataset] = useState<ExtractedTableDataset | null>(null);
  const [destinationMode, setDestinationMode] = useState<'new' | 'existing'>('new');
  const [targetFormId, setTargetFormId] = useState<string>(forms[0]?.id || '');

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const startCamera = async (desiredFacing: 'environment' | 'user' = facingMode) => {
    setCameraError(null);
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Camera access is unavailable in this browser. Use "Upload Page Photo" below to scan a document image instead.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: desiredFacing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setCameraError(
        'Could not open the camera. Please grant camera permission or upload a photo of the page below.'
      );
    }
  };

  const mergeScannedPageIntoDataset = (incoming: ExtractedTableDataset) => {
    setPagesScanned((n) => n + 1);
    setDataset((prev) => {
      if (!prev) return incoming;
      // Append additional scanned page rows matching existing column count
      const colCount = prev.columns.length;
      const alignedRows = incoming.rows.map((row) =>
        Array.from({ length: colCount }, (_, idx) => (row[idx] ?? '').trim())
      );
      return {
        ...prev,
        rows: [...prev.rows, ...alignedRows],
        confidenceNote: `Combined ${pagesScanned + 1} scanned pages (${prev.rows.length + alignedRows.length} total rows).`,
      };
    });
  };

  const runExtractionOnDataUrl = async (dataUrl: string) => {
    setCameraError(null);
    setCapturedPreview(dataUrl);
    setScanning(true);
    setScanStatus('Analyzing image & detecting table layout…');
    setScanPercent(10);
    try {
      const extracted = await extractTableFromCapturedPage(
        dataUrl,
        dataset?.tableTitle || `Scanned Sheet ${new Date().toLocaleDateString()}`,
        (status, pct) => {
          setScanStatus(status);
          if (typeof pct === 'number') setScanPercent(pct);
        }
      );
      mergeScannedPageIntoDataset(extracted);
      if (!targetFormId && forms[0]) {
        setTargetFormId(forms[0].id);
      }
      onToast(
        `Scanned ${extracted.rows.length} rows across ${extracted.columns.length} columns!`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to read table data from this page.';
      setCameraError(msg);
      onToast(msg, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleCaptureFromCamera = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setCameraError('Camera stream is still initializing. Wait a second and try capturing again.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frameDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    await runExtractionOnDataUrl(frameDataUrl);
  };

  const handleUploadPagePhoto = async (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (dataUrl) {
        void runExtractionOnDataUrl(dataUrl);
      }
    };
    reader.readAsDataURL(file);
    if (uploadInputRef.current) uploadInputRef.current.value = '';
  };

  const updateColumn = (colIdx: number, patch: { label?: string; type?: FieldType }) => {
    setDataset((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c, i) => (i === colIdx ? { ...c, ...patch } : c)),
          }
        : prev
    );
  };

  const removeColumn = (colIdx: number) => {
    setDataset((prev) => {
      if (!prev || prev.columns.length <= 1) return prev;
      return {
        ...prev,
        columns: prev.columns.filter((_, i) => i !== colIdx),
        rows: prev.rows.map((r) => r.filter((_, i) => i !== colIdx)),
      };
    });
  };

  const addColumn = () => {
    setDataset((prev) =>
      prev && prev.columns.length < 40
        ? {
            ...prev,
            columns: [...prev.columns, { label: `Column ${prev.columns.length + 1}`, type: 'text' }],
            rows: prev.rows.map((r) => [...r, '']),
          }
        : prev
    );
  };

  const updateCell = (rowIdx: number, colIdx: number, val: string) => {
    setDataset((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r, rI) =>
              rI === rowIdx ? r.map((cell, cI) => (cI === colIdx ? val : cell)) : r
            ),
          }
        : prev
    );
  };

  const removeRow = (rowIdx: number) => {
    setDataset((prev) =>
      prev ? { ...prev, rows: prev.rows.filter((_, i) => i !== rowIdx) } : prev
    );
  };

  const addRow = () => {
    setDataset((prev) =>
      prev ? { ...prev, rows: [...prev.rows, prev.columns.map(() => '')] } : prev
    );
  };

  const handleSaveScannedTable = () => {
    if (!dataset) return;
    stopCamera();
    if (destinationMode === 'existing') {
      const target = forms.find((f) => f.id === targetFormId);
      if (!target) {
        onToast('Select a destination table first.', 'warning');
        return;
      }
      const mapped = mapExtractedRowsToExistingForm(dataset, target, settings.refPrefix);
      onAppendToExistingForm(target.id, mapped);
      setDataset(null);
      setCapturedPreview(null);
      setPagesScanned(0);
      return;
    }

    const { form, records } = buildFormAndRecordsFromExtractedTable(dataset, {
      refPrefix: settings.refPrefix,
      venue: settings.departmentName,
      description: `Live scanned page table (${pagesScanned || 1} page${pagesScanned === 1 ? '' : 's'}, ${dataset.rows.length} rows).`,
    });
    onCommitNewTable(form, records);
    setDataset(null);
    setCapturedPreview(null);
    setPagesScanned(0);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Live Camera Viewport & Controls */}
        <section className="lg:col-span-5 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ScanText className="w-4 h-4 text-[var(--brand-primary)]" />
              Live Page Data Scanner
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Point your camera at any printed or handwritten attendance sheet, roster, or page — extracts every column and row identically into a separate system table.
            </p>
          </div>

          {cameraError && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{cameraError}</span>
            </div>
          )}

          {/* Camera Viewport / Preview */}
          <div
            className={`relative rounded-2xl overflow-hidden aspect-[4/3] flex items-center justify-center border transition-colors ${
              cameraActive || capturedPreview
                ? 'bg-slate-900 border-sky-200/80'
                : 'bg-luminous-banner border-sky-200/90 shadow-inner'
            }`}
          >
            {cameraActive ? (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full object-cover"
                />
                {/* Alignment Guide Overlay */}
                <div className="pointer-events-none absolute inset-4 border-2 border-white/65 rounded-xl" />
                <div className="pointer-events-none absolute bottom-3 inset-x-3 text-center">
                  <span className="inline-block rounded-lg bg-slate-950/75 px-3 py-1 text-[11px] font-medium text-white">
                    Align the full table inside the frame and hold steady
                  </span>
                </div>
              </>
            ) : capturedPreview ? (
              <img
                src={capturedPreview}
                alt="Last scanned document page"
                className="w-full h-full object-contain bg-slate-950"
              />
            ) : (
              <div className="text-center p-6 space-y-3 max-w-sm">
                <div className="w-14 h-14 rounded-2xl bg-white border border-sky-200/90 text-[var(--brand-primary)] shadow-sm flex items-center justify-center mx-auto">
                  <Camera className="w-7 h-7" />
                </div>
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Camera Ready for Live Page Scan
                  </p>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Start the live camera to scan physical pages directly, or upload a page photo from your device.
                  </p>
                </div>
              </div>
            )}

            {scanning && (
              <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2.5 text-white p-5 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-sky-300" />
                <p className="text-xs font-bold">{scanStatus}</p>
                <div className="w-48 h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-sky-400 transition-all duration-200"
                    style={{ width: `${Math.max(8, Math.min(100, scanPercent))}%` }}
                  />
                </div>
                <p className="text-[11px] text-slate-300">
                  Reading every column header and row same-to-same
                </p>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="space-y-2.5">
            {!cameraActive ? (
              <button
                type="button"
                disabled={scanning}
                onClick={() => void startCamera(facingMode)}
                className="w-full min-h-[46px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs active:scale-[0.99] transition-all"
              >
                <Camera className="w-4 h-4" />
                {pagesScanned > 0 ? 'Start Camera to Scan Next Page' : 'Start Live Page Camera'}
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void handleCaptureFromCamera()}
                  className="col-span-2 min-h-[46px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] transition-all"
                >
                  <ScanText className="w-4 h-4" />
                  {scanning
                    ? 'Extracting…'
                    : pagesScanned > 0
                      ? `Capture Page ${pagesScanned + 1} & Append Rows`
                      : 'Capture Page & Extract Table'}
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    const next = facingMode === 'environment' ? 'user' : 'environment';
                    setFacingMode(next);
                    void startCamera(next);
                  }}
                  className="min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Switch Camera
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="min-h-[42px] px-3 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  Stop Camera
                </button>
              </div>
            )}

            <input
              ref={uploadInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleUploadPagePhoto(e.target.files?.[0])}
            />
            <button
              type="button"
              disabled={scanning}
              onClick={() => uploadInputRef.current?.click()}
              className="w-full min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4 text-[var(--brand-primary)]" />
              {pagesScanned > 0
                ? 'Upload Next Page Image / Screenshot'
                : 'Upload Image, Photo or Screenshot'}
            </button>
          </div>
        </section>

        {/* Right: Same-to-Same Editable Extracted Table */}
        <section className="lg:col-span-7 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Table2 className="w-4 h-4 text-[var(--brand-primary)]" />
                Extracted Page Table (Same-to-Same)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Review or fine-tune any column header or cell, scan additional pages if needed, then save as a separate table.
              </p>
            </div>
            {dataset && (
              <button
                type="button"
                onClick={() => {
                  setDataset(null);
                  setCapturedPreview(null);
                  setPagesScanned(0);
                }}
                className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Clear Scan
              </button>
            )}
          </div>

          {!dataset ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-10 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800">No page scanned yet</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Start the camera on the left and capture any printed sheet, attendance register, or handwritten list. Every row and column will appear here ready to save as its own dedicated table.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Destination & Table Name */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Save Destination
                  </label>
                  <div className="grid grid-cols-2 items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => setDestinationMode('new')}
                      className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                        destinationMode === 'new'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      New Table
                    </button>
                    <button
                      type="button"
                      disabled={forms.length === 0}
                      onClick={() => setDestinationMode('existing')}
                      className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap disabled:opacity-40 ${
                        destinationMode === 'existing'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Append Existing
                    </button>
                  </div>
                </div>

                {destinationMode === 'new' ? (
                  <div className="sm:col-span-7">
                    <label htmlFor="scan-table-title" className="block text-xs font-semibold text-slate-700 mb-1">
                      Separate Table Title
                    </label>
                    <input
                      id="scan-table-title"
                      type="text"
                      value={dataset.tableTitle}
                      onChange={(e) =>
                        setDataset((prev) => (prev ? { ...prev, tableTitle: e.target.value } : prev))
                      }
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-900"
                    />
                  </div>
                ) : (
                  <div className="sm:col-span-7">
                    <label htmlFor="scan-target-form" className="block text-xs font-semibold text-slate-700 mb-1">
                      Append Into Table
                    </label>
                    <select
                      id="scan-target-form"
                      value={targetFormId}
                      onChange={(e) => setTargetFormId(e.target.value)}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-900"
                    >
                      {forms.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
                <span className="font-mono-tabular">
                  {pagesScanned} page{pagesScanned === 1 ? '' : 's'} scanned · {dataset.columns.length}{' '}
                  columns · {dataset.rows.length} rows
                </span>
                <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={addColumn}
                    className="min-h-[38px] sm:min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Column
                  </button>
                  <button
                    type="button"
                    onClick={addRow}
                    className="min-h-[38px] sm:min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Row
                  </button>
                </div>
              </div>

              {/* Editable Table Grid */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-[360px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-2 font-mono-tabular text-slate-500 w-9">#</th>
                      {dataset.columns.map((col, colIdx) => (
                        <th key={colIdx} className="px-2 py-2 min-w-[140px]">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={col.label}
                                aria-label={`Scanned column ${colIdx + 1}`}
                                onChange={(e) => updateColumn(colIdx, { label: e.target.value })}
                                className="w-full min-h-[28px] rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-900"
                              />
                              {dataset.columns.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => removeColumn(colIdx)}
                                  aria-label={`Delete column ${col.label}`}
                                  className="w-6 h-6 rounded text-slate-400 hover:text-red-600 flex items-center justify-center shrink-0"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                            {destinationMode === 'new' && (
                              <select
                                value={col.type}
                                aria-label={`Scanned column ${colIdx + 1} type`}
                                onChange={(e) =>
                                  updateColumn(colIdx, { type: e.target.value as FieldType })
                                }
                                className="w-full min-h-[24px] rounded border border-slate-200 bg-white px-1 text-[11px] text-slate-600"
                              >
                                {COLUMN_TYPES.map((ct) => (
                                  <option key={ct.value} value={ct.value}>
                                    {ct.label}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </th>
                      ))}
                      <th className="px-2 py-2 w-9" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {dataset.rows.map((row, rowIdx) => (
                      <tr key={rowIdx} className="hover:bg-slate-50/70">
                        <td className="px-2.5 py-1.5 font-mono-tabular text-slate-400">
                          {rowIdx + 1}
                        </td>
                        {dataset.columns.map((_, colIdx) => (
                          <td key={colIdx} className="px-2 py-1.5">
                            <input
                              type="text"
                              value={row[colIdx] ?? ''}
                              aria-label={`Scanned row ${rowIdx + 1} column ${colIdx + 1}`}
                              onChange={(e) => updateCell(rowIdx, colIdx, e.target.value)}
                              className="w-full min-h-[30px] rounded border border-transparent hover:border-slate-200 focus:border-[var(--brand-primary)] bg-transparent px-2 text-xs text-slate-800 focus:outline-none"
                            />
                          </td>
                        ))}
                        <td className="px-2 py-1.5 text-right">
                          <button
                            type="button"
                            onClick={() => removeRow(rowIdx)}
                            aria-label={`Remove row ${rowIdx + 1}`}
                            className="w-6 h-6 rounded text-slate-400 hover:text-red-600 inline-flex items-center justify-center"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleSaveScannedTable}
                  className="w-full sm:w-auto min-h-[46px] sm:min-h-[44px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {destinationMode === 'new'
                    ? `Create Separate Table in System (${dataset.rows.length} Rows)`
                    : `Save ${dataset.rows.length} Rows to Table`}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

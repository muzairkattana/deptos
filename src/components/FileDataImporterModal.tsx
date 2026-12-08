import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings, FieldType, FormRecord } from '../types';
import {
  buildFormAndRecordsFromExtractedTable,
  extractTableFromAnyFile,
  mapExtractedRowsToExistingForm,
  type ExtractedTableDataset,
} from '../utils/documentTableExtractor';

interface FileDataImporterModalProps {
  open: boolean;
  forms: DeptForm[];
  settings: DeptSettings;
  onClose: () => void;
  onCommitNewTable: (form: DeptForm, records: FormRecord[]) => void;
  onAppendToExistingForm: (formId: string, records: FormRecord[]) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const COLUMN_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'datetime', label: 'Timestamp (Date & Time)' },
  { value: 'date', label: 'Date' },
  { value: 'time', label: 'Time' },
  { value: 'location', label: 'Venue / Room' },
  { value: 'file', label: 'File Upload' },
];

export const FileDataImporterModal: React.FC<FileDataImporterModalProps> = ({
  open,
  forms,
  settings,
  onClose,
  onCommitNewTable,
  onAppendToExistingForm,
  onToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractStatus, setExtractStatus] = useState<string>('Extracting table structure & rows…');
  const [extractPercent, setExtractPercent] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [dataset, setDataset] = useState<ExtractedTableDataset | null>(null);
  const [destinationMode, setDestinationMode] = useState<'new' | 'existing'>('new');
  const [targetFormId, setTargetFormId] = useState<string>(forms[0]?.id || '');

  if (!open) return null;

  const resetState = () => {
    setDataset(null);
    setError(null);
    setExtracting(false);
    setDestinationMode('new');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const processFile = async (file: File | null | undefined) => {
    if (!file) return;
    setError(null);
    setExtracting(true);
    setExtractStatus(`Analyzing "${file.name}"…`);
    setExtractPercent(10);
    try {
      const extracted = await extractTableFromAnyFile(file, (status, pct) => {
        setExtractStatus(status);
        if (typeof pct === 'number') setExtractPercent(pct);
      });
      setDataset(extracted);
      if (forms[0] && !targetFormId) {
        setTargetFormId(forms[0].id);
      }
      onToast(
        `Extracted ${extracted.columns.length} columns and ${extracted.rows.length} rows from "${file.name}".`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to extract structured data from this file.';
      setError(msg);
      onToast(msg, 'error');
    } finally {
      setExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const updateColumn = (colIdx: number, patch: { label?: string; type?: FieldType }) => {
    setDataset((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        columns: prev.columns.map((c, i) => (i === colIdx ? { ...c, ...patch } : c)),
      };
    });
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
    setDataset((prev) => {
      if (!prev || prev.columns.length >= 40) return prev;
      return {
        ...prev,
        columns: [...prev.columns, { label: `Column ${prev.columns.length + 1}`, type: 'text' }],
        rows: prev.rows.map((r) => [...r, '']),
      };
    });
  };

  const updateCell = (rowIdx: number, colIdx: number, val: string) => {
    setDataset((prev) => {
      if (!prev) return prev;
      const nextRows = prev.rows.map((r, rI) =>
        rI === rowIdx ? r.map((cell, cI) => (cI === colIdx ? val : cell)) : r
      );
      return { ...prev, rows: nextRows };
    });
  };

  const removeRow = (rowIdx: number) => {
    setDataset((prev) => {
      if (!prev) return prev;
      return { ...prev, rows: prev.rows.filter((_, i) => i !== rowIdx) };
    });
  };

  const addEmptyRow = () => {
    setDataset((prev) => {
      if (!prev) return prev;
      return { ...prev, rows: [...prev.rows, prev.columns.map(() => '')] };
    });
  };

  const handleSaveDataset = () => {
    if (!dataset) return;
    if (dataset.columns.length === 0) {
      setError('Add at least one column before saving.');
      return;
    }

    if (destinationMode === 'existing') {
      const existing = forms.find((f) => f.id === targetFormId);
      if (!existing) {
        setError('Please select an existing form table to append into.');
        return;
      }
      const mapped = mapExtractedRowsToExistingForm(dataset, existing, settings.refPrefix);
      onAppendToExistingForm(existing.id, mapped);
      handleClose();
      return;
    }

    const { form, records } = buildFormAndRecordsFromExtractedTable(dataset, {
      refPrefix: settings.refPrefix,
      venue: settings.departmentName,
    });
    onCommitNewTable(form, records);
    handleClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-importer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full sm:max-w-5xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70">
          <div className="min-w-0">
            <h2 id="file-importer-title" className="text-base sm:text-lg font-bold text-slate-900 truncate">
              Import Any File &amp; Auto-Create Table
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Upload CSV, Excel (.xlsx/.xls), PDF, Word (.docx), or Image — extracts rows automatically into a dedicated live table.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close file importer"
            className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-200/70 flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!dataset ? (
            <div className="space-y-4">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,.tsv,.pdf,.docx,.txt,image/*"
                className="hidden"
                onChange={(e) => void processFile(e.target.files?.[0])}
              />

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  void processFile(e.dataTransfer.files?.[0]);
                }}
                onClick={() => !extracting && fileInputRef.current?.click()}
                className={`rounded-2xl border-2 border-dashed p-10 text-center cursor-pointer transition-colors ${
                  dragging
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)]/60'
                    : 'border-slate-300 bg-slate-50/70 hover:border-[var(--brand-primary)] hover:bg-slate-50'
                }`}
              >
                {extracting ? (
                  <div className="space-y-3 py-4">
                    <Loader2 className="w-10 h-10 text-[var(--brand-primary)] animate-spin mx-auto" />
                    <p className="text-sm font-bold text-slate-900">{extractStatus}</p>
                    <div className="w-56 h-1.5 rounded-full bg-slate-200 overflow-hidden mx-auto">
                      <div
                        className="h-full bg-[var(--brand-primary)] transition-all duration-200"
                        style={{ width: `${Math.max(8, Math.min(100, extractPercent))}%` }}
                      />
                    </div>
                    <p className="text-xs text-slate-600 max-w-md mx-auto">
                      Reading structure and aligning every column and row identically to your source document.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="w-14 h-14 rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center mx-auto">
                      <Upload className="w-7 h-7" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Drop any document here or click to browse
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Maximum 12 MB · Creates an isolated, searchable, exportable table synced live to cloud storage
                      </p>
                    </div>
                    <div className="pt-2 flex flex-wrap items-center justify-center gap-4 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                        CSV / Excel (.xlsx, .xls)
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <FileText className="w-4 h-4 text-red-600" />
                        PDF &amp; Word (.docx)
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <ImageIcon className="w-4 h-4 text-sky-600" />
                        Images (PNG, JPG, WEBP)
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Summary Bar + Replace File */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900">
                    Source: {dataset.sourceLabel}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {dataset.confidenceNote ||
                      `${dataset.columns.length} columns · ${dataset.rows.length} rows ready to import`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetState}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                >
                  Choose Different File
                </button>
              </div>

              {/* Destination & Table Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                <div className="sm:col-span-4">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Import Mode
                  </label>
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200/80">
                    <button
                      type="button"
                      onClick={() => setDestinationMode('new')}
                      className={`flex-1 min-h-[36px] px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        destinationMode === 'new'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      New Separate Table
                    </button>
                    <button
                      type="button"
                      disabled={forms.length === 0}
                      onClick={() => setDestinationMode('existing')}
                      className={`flex-1 min-h-[36px] px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-40 ${
                        destinationMode === 'existing'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Append Existing
                    </button>
                  </div>
                </div>

                {destinationMode === 'new' ? (
                  <>
                    <div className="sm:col-span-5">
                      <label htmlFor="import-table-title" className="block text-xs font-semibold text-slate-700 mb-1">
                        Table / Event Title
                      </label>
                      <input
                        id="import-table-title"
                        type="text"
                        value={dataset.tableTitle}
                        onChange={(e) =>
                          setDataset((prev) => (prev ? { ...prev, tableTitle: e.target.value } : prev))
                        }
                        placeholder="e.g., Fall 2026 AI Seminar Roster"
                        className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label htmlFor="import-table-category" className="block text-xs font-semibold text-slate-700 mb-1">
                        Category
                      </label>
                      <input
                        id="import-table-category"
                        type="text"
                        value={dataset.category}
                        onChange={(e) =>
                          setDataset((prev) => (prev ? { ...prev, category: e.target.value } : prev))
                        }
                        placeholder="Event, Seminar, Sheet…"
                        className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                      />
                    </div>
                  </>
                ) : (
                  <div className="sm:col-span-8">
                    <label htmlFor="import-target-form" className="block text-xs font-semibold text-slate-700 mb-1">
                      Target Form Table
                    </label>
                    <select
                      id="import-target-form"
                      value={targetFormId}
                      onChange={(e) => setTargetFormId(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900"
                    >
                      {forms.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.title} ({f.fields.length} columns)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Editable Extracted Table Preview */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                    <Table2 className="w-4 h-4 text-[var(--brand-primary)]" />
                    Extracted Data Preview —{' '}
                    <span className="font-mono-tabular">{dataset.columns.length}</span> columns ·{' '}
                    <span className="font-mono-tabular">{dataset.rows.length}</span> rows
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={addColumn}
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Column
                    </button>
                    <button
                      type="button"
                      onClick={addEmptyRow}
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Row
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 font-mono-tabular text-slate-500 w-10">#</th>
                        {dataset.columns.map((col, colIdx) => (
                          <th key={colIdx} className="px-2 py-2 min-w-[165px]">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={col.label}
                                  aria-label={`Column ${colIdx + 1} header`}
                                  onChange={(e) => updateColumn(colIdx, { label: e.target.value })}
                                  className="w-full min-h-[30px] rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-900"
                                />
                                {dataset.columns.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeColumn(colIdx)}
                                    aria-label={`Remove column ${col.label}`}
                                    className="w-7 h-7 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              {destinationMode === 'new' && (
                                <select
                                  value={col.type}
                                  aria-label={`Column ${colIdx + 1} type`}
                                  onChange={(e) =>
                                    updateColumn(colIdx, { type: e.target.value as FieldType })
                                  }
                                  className="w-full min-h-[26px] rounded-md border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-600"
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
                        <th className="px-2 py-2 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {dataset.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={dataset.columns.length + 2}
                            className="px-4 py-6 text-center text-slate-500"
                          >
                            No data rows detected yet — you can still create this table schema or add rows above.
                          </td>
                        </tr>
                      ) : (
                        dataset.rows.map((row, rowIdx) => (
                          <tr key={rowIdx} className="hover:bg-slate-50/70">
                            <td className="px-3 py-1.5 font-mono-tabular text-slate-400">
                              {rowIdx + 1}
                            </td>
                            {dataset.columns.map((_, colIdx) => (
                              <td key={colIdx} className="px-2 py-1.5">
                                <input
                                  type="text"
                                  value={row[colIdx] ?? ''}
                                  aria-label={`Row ${rowIdx + 1} Column ${colIdx + 1}`}
                                  onChange={(e) => updateCell(rowIdx, colIdx, e.target.value)}
                                  className="w-full min-h-[32px] rounded-md border border-transparent hover:border-slate-200 focus:border-[var(--brand-primary)] focus:bg-white bg-transparent px-2 text-xs text-slate-800 focus:outline-none"
                                />
                              </td>
                            ))}
                            <td className="px-2 py-1.5 text-right">
                              <button
                                type="button"
                                onClick={() => removeRow(rowIdx)}
                                aria-label={`Delete row ${rowIdx + 1}`}
                                className="w-7 h-7 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 inline-flex items-center justify-center"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/60 flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            Cancel
          </button>
          {dataset && (
            <button
              type="button"
              onClick={handleSaveDataset}
              className="min-h-[42px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
            >
              <CheckCircle2 className="w-4 h-4" />
              {destinationMode === 'new'
                ? `Create Separate Table (${dataset.rows.length} Rows)`
                : `Import ${dataset.rows.length} Rows into Table`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

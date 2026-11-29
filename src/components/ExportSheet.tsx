import React, { useState } from 'react';
import { Download, FileArchive, FileSpreadsheet, FileText, ShieldCheck, Table, X } from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  downloadBatchVerificationBadgesZip,
  exportRecordsToCsv,
  exportRecordsToExcel,
  exportRecordsToOfficialPdf,
} from '../services/exports';

interface ExportSheetProps {
  open: boolean;
  form: DeptForm | null;
  records: FormRecord[];
  settings: DeptSettings;
  onClose: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const ExportSheet: React.FC<ExportSheetProps> = ({
  open,
  form,
  records,
  settings,
  onClose,
  onToast,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [badgeProgress, setBadgeProgress] = useState<string | null>(null);

  if (!open || !form) return null;

  const handleExcel = () => {
    try {
      setBusyAction('xlsx');
      const fileName = exportRecordsToExcel(form, records, settings);
      onToast(`Downloaded Excel workbook: ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Excel export failed.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePdf = async () => {
    try {
      setBusyAction('pdf');
      const fileName = await exportRecordsToOfficialPdf(form, records, settings);
      onToast(`Downloaded Official PDF: ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'PDF generation failed.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCsv = () => {
    try {
      setBusyAction('csv');
      const fileName = exportRecordsToCsv(form, records);
      onToast(`Downloaded CSV export: ${fileName}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'CSV export failed.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBadgesZip = async () => {
    if (records.length === 0) {
      onToast('No participant records available to package verification badges.', 'warning');
      return;
    }
    try {
      setBusyAction('badges-zip');
      setBadgeProgress(`0 / ${records.length}`);
      const res = await downloadBatchVerificationBadgesZip({
        form,
        records,
        settings,
        format: 'both',
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        onProgress: (completed, total) => {
          setBadgeProgress(`${completed} / ${total}`);
        },
      });
      onToast(
        `Downloaded ${res.count} participant verification badge(s) in ${res.fileName}`,
        'success'
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Verification badges ZIP export failed.',
        'error'
      );
    } finally {
      setBusyAction(null);
      setBadgeProgress(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-sheet-title"
    >
      <div className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
        <div className="sm:hidden w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3" />

        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-slate-100">
          <div>
            <h2 id="export-sheet-title" className="text-lg font-bold text-slate-900">
              Export &amp; Official Report
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {form.title} · <span className="tabular-nums font-medium">{records.length}</span> records
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export sheet"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-3">
          <button
            type="button"
            data-testid="export-sheet-badges-zip-btn"
            onClick={() => void handleBadgesZip()}
            disabled={busyAction !== null || records.length === 0}
            className="w-full min-h-[64px] flex items-center justify-between gap-4 p-4 rounded-xl border border-emerald-200 bg-emerald-50/50 hover:border-emerald-400 hover:bg-emerald-50 disabled:opacity-45 text-left transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  Participant Verification Badges (.zip)
                </p>
                <p className="text-xs text-slate-500 truncate">
                  Bundle every participant’s QR Verification Badge (PNG + PDF) into one ZIP archive
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-emerald-700 whitespace-nowrap shrink-0 flex items-center gap-1">
              <FileArchive className="w-4 h-4" />
              {busyAction === 'badges-zip' ? `Packing ${badgeProgress || ''}…` : 'ZIP'}
            </span>
          </button>

          <button
            type="button"
            onClick={handlePdf}
            disabled={busyAction !== null}
            className="w-full min-h-[64px] flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 hover:border-[var(--brand-primary)] hover:bg-[var(--brand-soft-bg)] text-left transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">Official Departmental PDF (.pdf)</p>
                <p className="text-xs text-slate-500 truncate">
                  Letterhead, crest, Ref {settings.refPrefix}, data table &amp; HOD signature block
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-[var(--dept-accent)] whitespace-nowrap shrink-0 flex items-center gap-1">
              <Download className="w-4 h-4" />
              {busyAction === 'pdf' ? 'Building…' : 'Export'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleExcel}
            disabled={busyAction !== null}
            className="w-full min-h-[64px] flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 hover:border-[var(--brand-primary)] hover:bg-[var(--brand-soft-bg)] text-left transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">Excel Workbook (.xlsx)</p>
                <p className="text-xs text-slate-500 truncate">
                  Auto-sized columns, Responses sheet &amp; Executive Summary tab
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-[var(--dept-accent)] whitespace-nowrap shrink-0 flex items-center gap-1">
              <Download className="w-4 h-4" />
              {busyAction === 'xlsx' ? 'Building…' : 'Export'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleCsv}
            disabled={busyAction !== null}
            className="w-full min-h-[60px] flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-left transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <Table className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">CSV Spreadsheet (.csv)</p>
                <p className="text-xs text-slate-500 truncate">
                  Lightweight UTF-8 table for LMS, Excel, or portal imports
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 flex items-center gap-1">
              <Download className="w-4 h-4" />
              Download
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import { Download, FileSpreadsheet, FileText, FolderUp, Table, X } from 'lucide-react';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  exportRecordsToCsv,
  exportRecordsToExcel,
  exportRecordsToOfficialPdf,
  generateOfficialPdfBlob,
} from '../services/exports';
import { archiveBlobToGoogleDrive, getWorkspaceAccessToken } from '../services/workspaceAuth';
import { ConfirmDialog } from './ConfirmDialog';

interface ExportSheetProps {
  open: boolean;
  form: DeptForm | null;
  records: FormRecord[];
  settings: DeptSettings;
  onClose: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
}

export const ExportSheet: React.FC<ExportSheetProps> = ({
  open,
  form,
  records,
  settings,
  onClose,
  onToast,
  onRequestGoogleSignIn,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [driveConfirmOpen, setDriveConfirmOpen] = useState(false);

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

  const executeDriveArchive = async () => {
    setDriveConfirmOpen(false);
    setBusyAction('drive');
    try {
      const { blob, fileName } = await generateOfficialPdfBlob(form, records, settings);
      const token = getWorkspaceAccessToken();

      if (token) {
        const folderName = `${settings.departmentName} — ${form.title}`;
        const uploaded = await archiveBlobToGoogleDrive(
          fileName,
          'application/pdf',
          blob,
          folderName,
          token
        );
        onToast(`Archived "${fileName}" to Google Drive folder.`, 'success');
        if (uploaded.webViewLink) {
          onToast(`Drive archive saved (ID: ${uploaded.fileId.slice(0, 8)}…)`, 'info');
        }
        return;
      }

      if (settings.appsScriptUrl) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        const res = await fetch('/api/apps-script-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webhookUrl: settings.appsScriptUrl,
            payload: {
              action: 'archiveDrive',
              folderName: `${settings.departmentName} — ${form.title}`,
              fileName,
              mimeType: 'application/pdf',
              contentBase64: base64,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Apps Script archive failed.');
        onToast(`Archived "${fileName}" via Apps Script Drive connector.`, 'success');
        return;
      }

      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace (or configure Apps Script URL in Settings) to archive directly to Drive.', 'warning');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Drive archive failed.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <>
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

            <button
              type="button"
              onClick={() => setDriveConfirmOpen(true)}
              disabled={busyAction !== null}
              className="w-full min-h-[60px] flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 text-left transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                  <FolderUp className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">Save to Google Drive</p>
                  <p className="text-xs text-slate-500 truncate">
                    Archive Official PDF into &ldquo;{settings.departmentName} — {form.title}&rdquo;
                  </p>
                </div>
              </div>
              <span className="text-xs font-semibold text-blue-600 whitespace-nowrap shrink-0">
                {busyAction === 'drive' ? 'Archiving…' : 'Archive'}
              </span>
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={driveConfirmOpen}
        title="Archive Official Report to Google Drive?"
        description={`This will upload the Official Departmental PDF for "${form.title}" (${records.length} records) to your Google Drive folder "${settings.departmentName} — ${form.title}".`}
        confirmLabel="Upload to Drive"
        onConfirm={executeDriveArchive}
        onCancel={() => setDriveConfirmOpen(false)}
      />
    </>
  );
};

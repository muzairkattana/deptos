import React, { useEffect, useState } from 'react';
import {
  CloudUpload,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { DeptForm, DeptNote, DeptSettings, FormRecord } from '../types';
import {
  archiveBlobToGoogleDrive,
  getWorkspaceAccessToken,
  listMyGoogleDriveFiles,
  type GoogleDriveFileItem,
} from '../services/workspaceAuth';
import { ConfirmDialog } from './ConfirmDialog';

interface GoogleDriveBrowserPanelProps {
  forms: DeptForm[];
  records: FormRecord[];
  notes: DeptNote[];
  settings: DeptSettings;
  onRequestGoogleSignIn: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

type DriveMimeFilter = 'all' | 'forms' | 'sheets' | 'docs' | 'pdf';

function formatMimeLabel(mime: string): string {
  if (mime === 'application/vnd.google-apps.form') return 'Google Form';
  if (mime === 'application/vnd.google-apps.spreadsheet') return 'Google Sheet';
  if (mime === 'application/vnd.google-apps.document') return 'Google Doc';
  if (mime === 'application/vnd.google-apps.folder') return 'Folder';
  if (mime === 'application/pdf') return 'PDF';
  return 'File';
}

export const GoogleDriveBrowserPanel: React.FC<GoogleDriveBrowserPanelProps> = ({
  forms,
  records,
  notes,
  settings,
  onRequestGoogleSignIn,
  onToast,
}) => {
  const [files, setFiles] = useState<GoogleDriveFileItem[]>([]);
  const [search, setSearch] = useState('');
  const [mimeFilter, setMimeFilter] = useState<DriveMimeFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);

  const token = getWorkspaceAccessToken();

  const loadFiles = async (silent = false) => {
    const liveToken = getWorkspaceAccessToken();
    if (!liveToken) {
      if (!silent) {
        onRequestGoogleSignIn();
        onToast('Sign in with your Google account to browse Google Drive files.', 'info');
      }
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await listMyGoogleDriveFiles(liveToken, {
        query: search,
        mimeFilter,
        pageSize: 30,
      });
      setFiles(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load Google Drive files.';
      setError(msg);
      if (!silent) onToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      void loadFiles(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, mimeFilter]);

  const executeArchiveSnapshot = async () => {
    setConfirmArchiveOpen(false);
    const liveToken = getWorkspaceAccessToken();
    if (!liveToken) {
      onRequestGoogleSignIn();
      return;
    }
    setIsArchiving(true);
    try {
      const snapshot = {
        exportedAt: new Date().toISOString(),
        university: settings.universityName,
        department: settings.departmentName,
        formsCount: forms.length,
        recordsCount: records.length,
        notesCount: notes.length,
        forms,
        records,
        notes,
      };
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json',
      });
      const fileName = `UETMEvents-Workspace-Archive-${new Date().toISOString().slice(0, 10)}.json`;
      const uploaded = await archiveBlobToGoogleDrive(
        fileName,
        'application/json',
        blob,
        `${settings.departmentName} — UETMEvents Archives`,
        liveToken
      );
      onToast(`Archived workspace backup to Google Drive (${fileName}).`, 'success');
      setFiles((prev) => [
        {
          id: uploaded.fileId,
          name: fileName,
          mimeType: 'application/json',
          webViewLink: uploaded.webViewLink,
          modifiedTime: new Date().toISOString(),
        },
        ...prev,
      ]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Drive upload failed.', 'error');
    } finally {
      setIsArchiving(false);
    }
  };

  return (
    <section
      data-testid="google-drive-browser-panel"
      className="rounded-2xl bg-white border border-slate-200 overflow-hidden"
    >
      <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Google Drive Explorer &amp; Cloud Archive
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Browse your connected Google Drive forms, sheets, and PDFs or archive a workspace
            snapshot directly into Drive.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!token ? (
            <button
              type="button"
              data-testid="drive-connect-google-btn"
              onClick={onRequestGoogleSignIn}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <FolderOpen className="w-4 h-4" />
              Connect Google Drive
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => loadFiles(false)}
                disabled={loading}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh Drive
              </button>
              <button
                type="button"
                data-testid="drive-archive-workspace-btn"
                disabled={isArchiving}
                onClick={() => setConfirmArchiveOpen(true)}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <CloudUpload className="w-4 h-4" />
                {isArchiving ? 'Archiving…' : 'Archive Backup to Drive'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadFiles(false);
          }}
          className="relative flex-1 flex items-center gap-2"
        >
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files in your Google Drive…"
            aria-label="Search files in Google Drive"
            className="w-full min-h-[38px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[var(--brand-primary)]"
          />
          <button
            type="submit"
            disabled={loading || !token}
            className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-45 text-xs font-semibold text-slate-700 whitespace-nowrap"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/60 self-start sm:self-auto">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'forms', label: 'Forms' },
              { id: 'sheets', label: 'Sheets' },
              { id: 'docs', label: 'Docs' },
              { id: 'pdf', label: 'PDFs' },
            ] as Array<{ id: DriveMimeFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMimeFilter(tab.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                mimeFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Results Area */}
      {!token ? (
        <div className="p-10 text-center space-y-3">
          <FolderOpen className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">Google Drive is not connected yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Sign in with your Gmail account to browse your Google Forms, Sheets, Docs, and PDFs
            directly from Google Drive or upload encrypted departmental backups.
          </p>
        </div>
      ) : error ? (
        <div className="p-6 text-center space-y-2">
          <p className="text-xs font-semibold text-red-600">{error}</p>
          <button
            type="button"
            onClick={() => loadFiles(false)}
            className="text-xs font-semibold text-[var(--brand-primary)] underline"
          >
            Try again
          </button>
        </div>
      ) : loading && files.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">Loading your Google Drive files…</div>
      ) : files.length === 0 ? (
        <div className="p-10 text-center space-y-1">
          <p className="text-sm font-semibold text-slate-800">No matching files in Google Drive</p>
          <p className="text-xs text-slate-500">
            Try switching the file filter above or archive a new workspace backup.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {files.map((file) => {
            const isSheet = file.mimeType === 'application/vnd.google-apps.spreadsheet';
            const isForm = file.mimeType === 'application/vnd.google-apps.form';
            return (
              <div
                key={file.id}
                className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                    {isSheet ? (
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    ) : isForm ? (
                      <FileText className="w-4 h-4 text-[var(--brand-primary)]" />
                    ) : (
                      <FolderOpen className="w-4 h-4 text-slate-500" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{file.name}</p>
                    <p className="text-xs text-slate-500 font-mono-tabular">
                      {formatMimeLabel(file.mimeType)}
                      {file.modifiedTime
                        ? ` · Updated ${new Date(file.modifiedTime).toLocaleDateString()}`
                        : ''}
                    </p>
                  </div>
                </div>
                {(() => {
                  const safeHref = /^https?:\/\//i.test(String(file.webViewLink || '').trim())
                    ? String(file.webViewLink).trim()
                    : '';
                  return safeHref ? (
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                    >
                      Open
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : null;
                })()}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirmArchiveOpen}
        title="Archive Workspace Snapshot to Google Drive?"
        description={`This will upload a JSON archive containing ${forms.length} form(s), ${records.length} record(s), and ${notes.length} note(s) into "${settings.departmentName} — UETMEvents Archives" on your Google Drive.`}
        confirmLabel="Upload to Drive"
        onConfirm={executeArchiveSnapshot}
        onCancel={() => setConfirmArchiveOpen(false)}
      />
    </section>
  );
};

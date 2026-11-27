import React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  CheckCircle2,
  ClipboardList,
  Cloud,
  Download,
  FilePlus2,
  FileSpreadsheet,
  FolderKanban,
  LogOut,
  Pin,
  QrCode,
  RefreshCw,
  Users,
} from 'lucide-react';
import type {
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormRecord,
  TabId,
  WorkspaceRole,
} from '../types';
import { computeDepartmentStats } from '../utils/deptLogic';
import { GoogleSignInButton } from './GoogleSignInButton';

interface HomeViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  role?: WorkspaceRole;
  workspaceUser: { displayName: string | null; email: string | null; photoURL?: string | null } | null;
  isSigningIn: boolean;
  isSyncingCloud?: boolean;
  lastCloudSyncLabel?: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onSyncCloud?: () => void;
  onNavigate: (tab: TabId) => void;
  onSelectFormForRecords: (formId: string) => void;
  onSelectFormForBuilder: (formId: string) => void;
  onOpenExport: (formId: string) => void;
  onOpenQrScannerTool: () => void;
  onOpenCertificatesTool: () => void;
  onOpenContactsTool: () => void;
  onOpenNotesTool: () => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  forms,
  records,
  contacts,
  notes,
  settings,
  role = 'Admin',
  workspaceUser,
  isSigningIn,
  isSyncingCloud = false,
  lastCloudSyncLabel = null,
  onSignIn,
  onSignOut,
  onSyncCloud,
  onNavigate,
  onSelectFormForRecords,
  onSelectFormForBuilder,
  onOpenExport,
  onOpenQrScannerTool,
  onOpenCertificatesTool,
  onOpenContactsTool,
  onOpenNotesTool,
}) => {
  const stats = computeDepartmentStats(forms, records, contacts, notes);
  const pinnedNotes = notes.filter((n) => n.pinned).slice(0, 3);
  const recentRecords = [...records]
    .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())
    .slice(0, 5);

  const formTitleById: Record<string, string> = {};
  for (const f of forms) {
    formTitleById[f.id] = f.title;
  }

  return (
    <div className="space-y-7 lg:space-y-8">
      {/* Departmental Overview Banner */}
      <section className="relative overflow-hidden rounded-[26px] bg-white border border-slate-200/85 p-6 sm:p-7 lg:p-8 shadow-[0_6px_24px_-10px_rgba(15,23,42,0.08)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 -right-16 w-64 h-64 rounded-full opacity-20"
          style={{
            background: 'radial-gradient(circle, var(--brand-primary) 0%, transparent 70%)',
          }}
        />
        <div className="relative flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="flex items-start gap-4 min-w-0">
            <div className="relative shrink-0">
              <div className="w-16 h-16 rounded-2xl border border-[var(--brand-border)] bg-white overflow-hidden flex items-center justify-center shadow-sm p-1.5">
                {settings.logoDataUrl ? (
                  <img
                    data-testid="home-department-logo"
                    src={settings.logoDataUrl}
                    alt={`${settings.departmentName} logo`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <FolderKanban className="w-6 h-6 text-[var(--brand-primary)]" />
                )}
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--brand-text-on-soft)] leading-snug">
                {settings.universityName}
              </p>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight text-balance mt-0.5">
                {settings.departmentName}
              </h1>
              {settings.tagline && (
                <p className="text-xs text-slate-500 mt-0.5 truncate">{settings.tagline}</p>
              )}
              <p className="text-xs text-slate-500 mt-1.5">
                Coordinator: <span className="font-medium text-slate-700">{settings.adminName}</span> · Ref{' '}
                <span className="font-mono-tabular font-semibold text-slate-700">{settings.refPrefix}</span>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 w-full lg:w-auto shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('forms')}
              className="min-h-[46px] px-4 sm:px-5 py-2.5 rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-all active:scale-[0.98] whitespace-nowrap"
            >
              <FilePlus2 className="w-4 h-4 shrink-0" />
              New Form
            </button>
            <button
              type="button"
              onClick={() => onNavigate('records')}
              className="min-h-[46px] px-4 sm:px-5 py-2.5 rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-800 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap"
            >
              <ClipboardList className="w-4 h-4 shrink-0 text-slate-600" />
              Manage Records
            </button>
          </div>
        </div>
      </section>

      {/* 4-Column KPI Strip */}
      <section aria-label="Organization key metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-5">
        <div className="rounded-[22px] bg-white border border-slate-200/85 p-5 sm:p-6 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] hover:-translate-y-0.5 hover:border-[var(--brand-border)] transition-all duration-200">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Active Forms</p>
            <span className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] flex items-center justify-center shrink-0">
              <FilePlus2 className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl sm:text-3xl font-bold text-slate-900 font-mono-tabular">
            {stats.activeForms}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            <span className="tabular-nums font-medium text-slate-700">{stats.totalForms}</span> total configured
          </p>
        </div>

        <div className="rounded-[22px] bg-white border border-slate-200/85 p-5 sm:p-6 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] hover:-translate-y-0.5 hover:border-[var(--brand-border)] transition-all duration-200">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Total Submissions</p>
            <span className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl sm:text-3xl font-bold text-slate-900 font-mono-tabular">
            {stats.totalRecords}
          </p>
          <p className="mt-1.5 text-xs text-emerald-700 font-medium">
            <span className="tabular-nums">{stats.verifiedRecords}</span> verified entries
          </p>
        </div>

        <div className="rounded-[22px] bg-white border border-slate-200/85 p-5 sm:p-6 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] hover:-translate-y-0.5 hover:border-amber-300 transition-all duration-200">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Needs Review</p>
            <span className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl sm:text-3xl font-bold text-slate-900 font-mono-tabular">
            {stats.pendingRecords + stats.flaggedRecords}
          </p>
          <p className="mt-1.5 text-xs text-amber-700 font-medium">
            <span className="tabular-nums">{stats.duplicateGroups}</span> duplicate group
            {stats.duplicateGroups === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-[22px] bg-white border border-slate-200/85 p-5 sm:p-6 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] hover:-translate-y-0.5 hover:border-slate-300 transition-all duration-200">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Directory &amp; Notes</p>
            <span className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl sm:text-3xl font-bold text-slate-900 font-mono-tabular">
            {stats.totalContacts}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            <span className="tabular-nums font-medium text-slate-700">{stats.pinnedNotes}</span> pinned admin notes
          </p>
        </div>
      </section>

      {/* Quick Action Bar */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 sm:gap-4">
        <button
          type="button"
          onClick={onOpenQrScannerTool}
          className="group min-h-[70px] p-3.5 sm:p-4 rounded-[20px] bg-white border border-slate-200/85 hover:border-[var(--dept-accent)] hover:shadow-md hover:-translate-y-0.5 text-left flex items-center gap-3 transition-all duration-200"
        >
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-[var(--brand-soft-bg)] group-hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <QrCode className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate">QR Scanner</p>
            <p className="text-[11px] sm:text-xs text-slate-500 truncate">Verify candidate pass</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenCertificatesTool}
          className="group min-h-[70px] p-3.5 sm:p-4 rounded-[20px] bg-white border border-slate-200/85 hover:border-emerald-400 hover:shadow-md hover:-translate-y-0.5 text-left flex items-center gap-3 transition-all duration-200"
        >
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-emerald-50 group-hover:bg-emerald-600 text-emerald-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Award className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate">Certificates</p>
            <p className="text-[11px] sm:text-xs text-slate-500 truncate">Auto-fit candidate names</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => forms[0] && onOpenExport(forms[0].id)}
          disabled={forms.length === 0}
          className="group min-h-[70px] p-3.5 sm:p-4 rounded-[20px] bg-white border border-slate-200/85 hover:border-amber-400 hover:shadow-md hover:-translate-y-0.5 disabled:opacity-50 text-left flex items-center gap-3 transition-all duration-200"
        >
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-amber-50 group-hover:bg-amber-600 text-amber-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Download className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate">Official PDF</p>
            <p className="text-[11px] sm:text-xs text-slate-500 truncate">Letterhead &amp; Excel</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenContactsTool}
          className="group min-h-[70px] p-3.5 sm:p-4 rounded-[20px] bg-white border border-slate-200/85 hover:border-slate-400 hover:shadow-md hover:-translate-y-0.5 text-left flex items-center gap-3 transition-all duration-200"
        >
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-slate-100 group-hover:bg-slate-900 text-slate-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Users className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] sm:text-sm font-semibold text-slate-900 truncate">CR Dispatch</p>
            <p className="text-[11px] sm:text-xs text-slate-500 truncate">WhatsApp &amp; Chat</p>
          </div>
        </button>
      </section>

      {/* 2-Column Main Dashboard Body */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-7 items-start">
        {/* Left 8 Cols: Active Forms + Recent Submissions */}
        <div className="lg:col-span-8 space-y-6 lg:space-y-7">
          {/* Departmental Forms List */}
          <section className="rounded-[24px] bg-white border border-slate-200/85 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.05)] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Departmental Forms</h2>
                <p className="text-xs text-slate-500">Live collection forms linked to departmental sheets</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('forms')}
                className="text-xs font-semibold text-[var(--dept-accent)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                Open Builder <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {forms.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm font-medium text-slate-700">No forms created yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Use the Form Builder to create your first event registration or nomination form.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('forms')}
                  className="mt-4 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] text-white text-sm font-semibold"
                >
                  Create First Form
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {forms.map((form) => {
                  const count = records.filter((r) => r.formId === form.id).length;
                  return (
                    <div
                      key={form.id}
                      className="px-6 py-4.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 truncate">{form.title}</h3>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {form.category} · Due {form.deadline || 'Open'} ·{' '}
                          <span className="font-mono-tabular text-slate-700 font-medium">
                            {count}
                            {form.maxResponses ? `/${form.maxResponses}` : ''}
                          </span>{' '}
                          responses ·{' '}
                          <span
                            className={
                              form.status === 'Active'
                                ? 'text-emerald-700 font-medium'
                                : form.status === 'Paused'
                                  ? 'text-amber-700 font-medium'
                                  : 'text-slate-500'
                            }
                          >
                            {form.status}
                          </span>
                          {form.certificateConfig?.enabled ? ' · Certificates ON' : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSelectFormForBuilder(form.id)}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-white transition-colors whitespace-nowrap"
                        >
                          Launch Card
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectFormForRecords(form.id)}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          View Sheet
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenExport(form.id)}
                          aria-label={`Export ${form.title}`}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-white transition-colors"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Submissions */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05)] overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Recent Submissions</h2>
                <p className="text-xs text-slate-500">Latest student and faculty form entries</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('records')}
                className="text-xs font-semibold text-[var(--dept-accent)] hover:underline whitespace-nowrap"
              >
                All Records
              </button>
            </div>
            {recentRecords.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 text-center">No submissions recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentRecords.map((rec) => {
                  const primaryName = rec.data.fullName || Object.values(rec.data)[0] || 'Entry';
                  const regNo = rec.data.regNo || rec.data.semester || '';
                  return (
                    <button
                      key={rec.id}
                      type="button"
                      onClick={() => onSelectFormForRecords(rec.formId)}
                      className="w-full px-5 py-3.5 text-left flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">{primaryName}</p>
                        <p className="text-xs text-slate-500 truncate mt-0.5">
                          {regNo ? <span className="font-mono-tabular">{regNo} · </span> : null}
                          {formTitleById[rec.formId] || 'Departmental Form'}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p
                          className={`text-xs font-semibold ${
                            rec.status === 'Verified'
                              ? 'text-emerald-700'
                              : rec.status === 'Flagged'
                                ? 'text-red-600'
                                : 'text-amber-700'
                          }`}
                        >
                          {rec.status}
                        </p>
                        <p className="text-[11px] text-slate-400 font-mono-tabular mt-0.5">
                          {new Date(rec.submittedAt).toLocaleDateString()}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right 4 Cols: Workspace Connection + Pinned Admin Notes */}
        <div className="lg:col-span-4 space-y-6">
          {/* Firebase Cloud Account & Firestore Persistence */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05)]">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">Cloud Account &amp; Sync</h2>
              <Cloud className="w-4 h-4 text-[var(--brand-primary)]" />
            </div>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Sign in with Google via Firebase Auth to sync forms and candidate records securely to Firestore.
            </p>
            <div className="mt-4">
              {workspaceUser ? (
                <div className="space-y-2.5">
                  <div className="rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] p-3.5 flex items-center gap-3">
                    {workspaceUser.photoURL ? (
                      <img
                        src={workspaceUser.photoURL}
                        alt={workspaceUser.displayName || 'Signed in user'}
                        referrerPolicy="no-referrer"
                        className="w-9 h-9 rounded-full border border-white shadow-xs shrink-0"
                      />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 text-[var(--brand-text-on-soft)] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {workspaceUser.displayName || 'Connected Account'}
                      </p>
                      <p className="text-xs text-slate-600 truncate">{workspaceUser.email}</p>
                      {lastCloudSyncLabel && (
                        <p className="text-[10px] text-emerald-700 font-medium mt-0.5">
                          Firestore synced · {lastCloudSyncLabel}
                        </p>
                      )}
                    </div>
                  </div>
                  {onSyncCloud && (
                    <button
                      type="button"
                      disabled={isSyncingCloud}
                      onClick={onSyncCloud}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                      {isSyncingCloud ? 'Syncing to Firestore…' : 'Sync Workspace to Firestore'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              ) : (
                <GoogleSignInButton onClick={onSignIn} loading={isSigningIn} />
              )}
            </div>
          </section>

          {/* Pinned Admin Notes */}
          <section className="rounded-[24px] bg-white border border-slate-200/90 p-5 shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05)]">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-bold text-slate-900">Pinned Notes</h2>
              <button
                type="button"
                onClick={onOpenNotesTool}
                className="text-xs font-semibold text-[var(--dept-accent)] hover:underline whitespace-nowrap"
              >
                All Notes
              </button>
            </div>
            {pinnedNotes.length === 0 ? (
              <p className="text-xs text-slate-500">Pin meeting minutes or deadlines from the Tools tab.</p>
            ) : (
              <div className="space-y-3">
                {pinnedNotes.map((note) => {
                  const doneCount = note.checklist.filter((c) => c.done).length;
                  const bgClass =
                    note.color === 'sage'
                      ? 'bg-[#F4FAF0] border-[#D7EBC8]'
                      : note.color === 'amber'
                        ? 'bg-amber-50/70 border-amber-200/70'
                        : note.color === 'sky'
                          ? 'bg-sky-50/70 border-sky-200/70'
                          : note.color === 'rose'
                            ? 'bg-rose-50/70 border-rose-200/70'
                            : 'bg-slate-50 border-slate-200';
                  return (
                    <div key={note.id} className={`rounded-xl border p-3.5 ${bgClass}`}>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">{note.title}</h3>
                        <Pin className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      </div>
                      <p className="text-xs text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                        {note.content}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-2 font-mono-tabular">
                        {note.dueDate ? `Due ${note.dueDate}` : 'No due date'}
                        {note.checklist.length > 0
                          ? ` · ${doneCount}/${note.checklist.length} tasks done`
                          : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

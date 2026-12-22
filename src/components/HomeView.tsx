import React, { useMemo, useState } from 'react';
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
  Inbox,
  LogOut,
  Pin,
  QrCode,
  RefreshCw,
  Trash2,
  Users,
} from 'lucide-react';
import type { FormEmailThread } from '../utils/formEmailInbox';
import type {
  DepartmentPortalAccount,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormRecord,
  TabId,
  WorkspaceRole,
} from '../types';
import { computeDepartmentStats } from '../utils/deptLogic';
import { buildFormDeletionSummary } from '../utils/formDeletion';
import {
  computeSmartOperationsActions,
  type SmartOperationAction,
} from '../utils/smartOperations';
import { ConfirmDialog } from './ConfirmDialog';
import { DashboardDepartmentAnalytics } from './DashboardDepartmentAnalytics';
import { SmartActionCenter } from './SmartActionCenter';

interface HomeViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  selectedFormId?: string;
  onSelectForm?: (formId: string) => void;
  openStudentQueries?: FormEmailThread[];
  onOpenQueriesInbox?: (thread?: FormEmailThread) => void;
  role?: WorkspaceRole;
  workspaceUser: { displayName: string | null; email: string | null; photoURL?: string | null } | null;
  isSyncingCloud?: boolean;
  lastCloudSyncLabel?: string | null;
  onSignOut: () => void;
  onSyncCloud?: () => void;
  onNavigate: (tab: TabId) => void;
  onSelectFormForRecords: (formId: string) => void;
  onSelectFormForBuilder: (formId: string) => void;
  onOpenExport: (formId: string) => void;
  onDeleteForm?: (formId: string) => void;
  onOpenQrScannerTool: () => void;
  onOpenCertificatesTool: () => void;
  onOpenContactsTool: () => void;
  onOpenNotesTool: () => void;
  onOpenDepartmentRecords?: (
    formId: string | null,
    departmentKey: string | null,
    options?: {
      departmentName?: string;
      attendanceFilter?: 'All' | 'Present' | 'Absent';
      groupByDepartment?: boolean;
      explanation?: string;
    }
  ) => void;
  onOpenDepartmentAttendance?: (
    formId: string | null,
    departmentKey: string | null,
    options?: {
      departmentName?: string;
      attendanceFilter?: 'all' | 'present' | 'absent';
      groupByDepartment?: boolean;
      explanation?: string;
    }
  ) => void;
  onOpenActiveForms?: () => void;
  onOpenSubmissions?: () => void;
  onOpenRecentRecord?: (record: FormRecord) => void;
  portalRoleLabel?: string;
  departments?: DepartmentPortalAccount[];
  isUniversityAdmin?: boolean;
  onExecuteSmartAction?: (action: SmartOperationAction) => void;
  onOpenNeedsReview?: () => void;
}

const HomeViewInner: React.FC<HomeViewProps> = ({
  forms,
  records,
  contacts,
  notes,
  settings,
  selectedFormId,
  onSelectForm,
  openStudentQueries = [],
  onOpenQueriesInbox,
  role = 'Admin',
  workspaceUser,
  isSyncingCloud = false,
  lastCloudSyncLabel = null,
  onSignOut,
  onSyncCloud,
  onNavigate,
  onSelectFormForRecords,
  onSelectFormForBuilder,
  onOpenExport,
  onDeleteForm,
  onOpenQrScannerTool,
  onOpenCertificatesTool,
  onOpenContactsTool,
  onOpenNotesTool,
  onOpenDepartmentRecords,
  onOpenDepartmentAttendance,
  onOpenActiveForms,
  onOpenSubmissions,
  onOpenRecentRecord,
  portalRoleLabel,
  departments,
  isUniversityAdmin = false,
  onExecuteSmartAction,
  onOpenNeedsReview,
}) => {
  const readOnly = role === 'Viewer';
  const [pendingDeleteFormId, setPendingDeleteFormId] = useState<string | null>(null);
  const stats = useMemo(
    () => computeDepartmentStats(forms, records, contacts, notes),
    [forms, records, contacts, notes]
  );

  const smartActions = useMemo(
    () =>
      computeSmartOperationsActions({
        forms,
        records,
        departments,
        isUniversityAdmin,
      }),
    [forms, records, departments, isUniversityAdmin]
  );

  const pinnedNotes = useMemo(() => notes.filter((n) => n.pinned).slice(0, 3), [notes]);

  const recentRecords = useMemo(
    () =>
      [...records]
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())
        .slice(0, 5),
    [records]
  );

  const { formTitleById, recordCountByFormId } = useMemo(() => {
    const titles: Record<string, string> = {};
    for (const f of forms) {
      titles[f.id] = f.title;
    }
    const counts: Record<string, number> = {};
    for (const r of records) {
      counts[r.formId] = (counts[r.formId] || 0) + 1;
    }
    return { formTitleById: titles, recordCountByFormId: counts };
  }, [forms, records]);

  const pendingDeleteForm = pendingDeleteFormId
    ? forms.find((f) => f.id === pendingDeleteFormId) || null
    : null;
  const pendingDeleteSummary = useMemo(
    () =>
      buildFormDeletionSummary(
        pendingDeleteForm,
        pendingDeleteForm ? recordCountByFormId[pendingDeleteForm.id] || 0 : 0
      ),
    [pendingDeleteForm, recordCountByFormId]
  );

  return (
    <div className="space-y-5 sm:space-y-6 lg:space-y-7">
      {/* Departmental Executive Hero Banner */}
      <section className="rounded-[22px] sm:rounded-[26px] bg-luminous-banner border border-[var(--brand-border)]/80 p-5 sm:p-6 lg:p-7 shadow-[0_8px_24px_-18px_rgba(15,23,42,0.14)]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 sm:gap-6">
          <div className="flex items-center sm:items-start gap-4 min-w-0">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border border-[var(--brand-border)]/90 bg-white overflow-hidden flex items-center justify-center shadow-[0_4px_12px_-8px_rgba(15,23,42,0.15)] p-1.5 shrink-0">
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
            <div className="min-w-0 flex-1">
              <p className="text-[11px] sm:text-xs font-semibold tracking-[0.04em] text-[var(--brand-text-on-soft)] leading-snug line-clamp-2 flex flex-wrap items-center gap-x-2">
                <span>{settings.universityName}</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono-tabular font-semibold text-slate-500">
                  {settings.refPrefix}
                </span>
              </p>
              <h1 className="font-display fluid-hero-title font-extrabold text-slate-900 tracking-tight text-balance mt-0.5 leading-tight">
                {settings.departmentName}
              </h1>
              <p className="text-xs text-slate-500 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {portalRoleLabel && (
                  <>
                    <span className="font-semibold text-slate-800">
                      {portalRoleLabel}
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                  </>
                )}
                <span>
                  Coordinator{' '}
                  <strong className="font-semibold text-slate-700">{settings.adminName}</strong>
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="tabular-nums">
                  <strong className="font-semibold text-slate-700">{stats.activeForms}</strong> active{' '}
                  {stats.activeForms === 1 ? 'form' : 'forms'}
                </span>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2.5 w-full lg:w-auto shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('forms')}
              className="min-h-[42px] px-4 sm:px-5 py-2.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors active:scale-[0.98] whitespace-nowrap"
            >
              <FilePlus2 className="w-4 h-4 shrink-0" />
              New Form
            </button>
            <button
              type="button"
              onClick={() => onNavigate('records')}
              className="min-h-[42px] px-4 sm:px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors active:scale-[0.98] whitespace-nowrap"
            >
              <ClipboardList className="w-4 h-4 shrink-0 text-[var(--brand-primary)]" />
              Records
            </button>
          </div>
        </div>
      </section>

      {/* 4-Column Precision KPI Strip (single elevation + live ratio progress rails) */}
      <section aria-label="Organization key metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <button
          type="button"
          data-testid="home-kpi-active-forms"
          onClick={() => (onOpenActiveForms ? onOpenActiveForms() : onNavigate('forms'))}
          className="group text-left rounded-2xl bg-white border border-slate-200/90 hover:border-slate-300 p-4 sm:p-5 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-500 truncate group-hover:text-slate-800 transition-colors">
              Active Forms
            </p>
            <FilePlus2 className="w-4 h-4 text-slate-400 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
          </div>
          <p className="mt-2.5 fluid-kpi-value font-bold text-slate-900 font-mono-tabular leading-none tracking-tight">
            {stats.activeForms}
          </p>
          <div className="mt-3 h-1 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--brand-primary)] transition-all duration-300"
              style={{
                width: `${stats.totalForms > 0 ? Math.min(100, Math.round((stats.activeForms / stats.totalForms) * 100)) : 0}%`,
              }}
            />
          </div>
          <p className="mt-2 text-[11px] sm:text-xs text-slate-500 truncate flex items-center justify-between gap-1">
            <span>
              <span className="tabular-nums font-semibold text-slate-700">{stats.totalForms}</span> configured
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
          </p>
        </button>

        <button
          type="button"
          data-testid="home-kpi-submissions"
          onClick={() => (onOpenSubmissions ? onOpenSubmissions() : onNavigate('records'))}
          className="group text-left rounded-2xl bg-white border border-slate-200/90 hover:border-slate-300 p-4 sm:p-5 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-500 truncate group-hover:text-slate-800 transition-colors">
              Submissions
            </p>
            <FileSpreadsheet className="w-4 h-4 text-slate-400 group-hover:text-emerald-600 shrink-0 transition-colors" />
          </div>
          <p className="mt-2.5 fluid-kpi-value font-bold text-slate-900 font-mono-tabular leading-none tracking-tight">
            {stats.totalRecords}
          </p>
          <div className="mt-3 h-1 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
              style={{
                width: `${stats.totalRecords > 0 ? Math.min(100, Math.round((stats.verifiedRecords / stats.totalRecords) * 100)) : 0}%`,
              }}
            />
          </div>
          <p className="mt-2 text-[11px] sm:text-xs text-slate-500 truncate flex items-center justify-between gap-1">
            <span>
              <span className="tabular-nums font-semibold text-emerald-700">
                {stats.verifiedRecords}
              </span>{' '}
              verified
            </span>
            <span className="font-mono-tabular text-[10.5px] text-slate-400">
              {stats.totalRecords > 0
                ? `${Math.round((stats.verifiedRecords / stats.totalRecords) * 100)}%`
                : '0%'}
            </span>
          </p>
        </button>

        <button
          type="button"
          data-testid="home-kpi-needs-review"
          onClick={() => (onOpenNeedsReview ? onOpenNeedsReview() : onNavigate('records'))}
          className="group text-left rounded-2xl bg-white border border-slate-200/90 hover:border-slate-300 p-4 sm:p-5 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-500 truncate group-hover:text-slate-800 transition-colors">
              Needs Review
            </p>
            <AlertTriangle className="w-4 h-4 text-slate-400 group-hover:text-amber-600 shrink-0 transition-colors" />
          </div>
          <p className="mt-2.5 fluid-kpi-value font-bold text-slate-900 font-mono-tabular leading-none tracking-tight">
            {stats.pendingRecords + stats.flaggedRecords}
          </p>
          <div className="mt-3 h-1 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-amber-500 transition-all duration-300"
              style={{
                width: `${
                  stats.totalRecords > 0
                    ? Math.min(
                        100,
                        Math.round(
                          ((stats.pendingRecords + stats.flaggedRecords) / stats.totalRecords) * 100
                        )
                      )
                    : 0
                }%`,
              }}
            />
          </div>
          <p className="mt-2 text-[11px] sm:text-xs text-slate-500 truncate flex items-center justify-between gap-1">
            <span>
              <span className="tabular-nums font-semibold text-amber-700">
                {stats.duplicateGroups}
              </span>{' '}
              duplicate{stats.duplicateGroups === 1 ? '' : 's'}
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-amber-600 shrink-0 transition-colors" />
          </p>
        </button>

        <button
          type="button"
          data-testid="home-kpi-directory"
          onClick={onOpenContactsTool}
          className="group text-left rounded-2xl bg-white border border-slate-200/90 hover:border-slate-300 p-4 sm:p-5 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-500 truncate group-hover:text-slate-800 transition-colors">
              Directory
            </p>
            <Users className="w-4 h-4 text-slate-400 group-hover:text-slate-900 shrink-0 transition-colors" />
          </div>
          <p className="mt-2.5 fluid-kpi-value font-bold text-slate-900 font-mono-tabular leading-none tracking-tight">
            {stats.totalContacts}
          </p>
          <div className="mt-3 h-1 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--brand-primary)] transition-all duration-300"
              style={{
                width: `${stats.totalContacts > 0 ? 100 : 0}%`,
                opacity: stats.totalContacts > 0 ? 0.35 : 0,
              }}
            />
          </div>
          <p className="mt-2 text-[11px] sm:text-xs text-slate-500 truncate flex items-center justify-between gap-1">
            <span>
              <span className="tabular-nums font-semibold text-slate-700">{stats.pinnedNotes}</span>{' '}
              pinned notes
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
          </p>
        </button>
      </section>

      {/* Unified Hairline-Divided Quick Tools Command Rail */}
      <section
        aria-label="Quick tools"
        className="rounded-2xl bg-white border border-slate-200/90 overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-100"
      >
        <button
          type="button"
          onClick={onOpenQrScannerTool}
          className="group min-h-[68px] px-4 py-3.5 hover:bg-[var(--brand-soft-bg)]/45 text-left flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] group-hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <QrCode className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">QR Scanner</p>
            <p className="text-[11px] text-slate-500 truncate">Verify badge pass</p>
          </div>
          <ArrowUpRight className="hidden sm:block w-3.5 h-3.5 text-slate-300 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
        </button>

        <button
          type="button"
          onClick={onOpenCertificatesTool}
          className="group min-h-[68px] px-4 py-3.5 hover:bg-[var(--brand-soft-bg)]/45 text-left flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-emerald-50 group-hover:bg-emerald-600 text-emerald-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Award className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">Certificates</p>
            <p className="text-[11px] text-slate-500 truncate">Design &amp; export</p>
          </div>
          <ArrowUpRight className="hidden sm:block w-3.5 h-3.5 text-slate-300 group-hover:text-emerald-600 shrink-0 transition-colors" />
        </button>

        <button
          type="button"
          onClick={() => {
            const targetId =
              (selectedFormId && forms.some((f) => f.id === selectedFormId) ? selectedFormId : forms[0]?.id) ||
              '';
            if (targetId) onOpenExport(targetId);
          }}
          disabled={forms.length === 0}
          className="group min-h-[68px] px-4 py-3.5 hover:bg-[var(--brand-soft-bg)]/45 disabled:opacity-45 text-left flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-amber-50 group-hover:bg-amber-600 text-amber-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Download className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">Official PDF</p>
            <p className="text-[11px] text-slate-500 truncate">Reports &amp; Excel</p>
          </div>
          <ArrowUpRight className="hidden sm:block w-3.5 h-3.5 text-slate-300 group-hover:text-amber-600 shrink-0 transition-colors" />
        </button>

        <button
          type="button"
          onClick={onOpenContactsTool}
          className="group min-h-[68px] px-4 py-3.5 hover:bg-[var(--brand-soft-bg)]/45 text-left flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] group-hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <Users className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">CR Dispatch</p>
            <p className="text-[11px] text-slate-500 truncate">WhatsApp &amp; Email</p>
          </div>
          <ArrowUpRight className="hidden sm:block w-3.5 h-3.5 text-slate-300 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
        </button>
      </section>

      {/* Live Priority Operations Queue */}
      <SmartActionCenter
        actions={smartActions}
        hasWorkspaceActivity={forms.length > 0 || records.length > 0}
        onExecuteAction={(action) => {
          if (onExecuteSmartAction) {
            onExecuteSmartAction(action);
            return;
          }
          if (action.target === 'attendance') {
            onNavigate('attendance');
          } else if (action.target === 'certificates') {
            onOpenCertificatesTool();
          } else if (action.target === 'form_builder' && action.formId) {
            onSelectFormForBuilder(action.formId);
          } else if (action.target === 'university_portals') {
            onNavigate('university');
          } else if (action.formId) {
            onSelectFormForRecords(action.formId);
          } else {
            onNavigate('records');
          }
        }}
      />

      {/* Department-Wise Student Strength & Attendance Analytics */}
      <DashboardDepartmentAnalytics
        forms={forms}
        records={records}
        selectedFormId={selectedFormId}
        onSelectForm={onSelectForm}
        onOpenDepartmentRecords={
          onOpenDepartmentRecords ??
          ((formId) => {
            if (formId) onSelectFormForRecords(formId);
            else onNavigate('records');
          })
        }
        onOpenDepartmentAttendance={
          onOpenDepartmentAttendance ??
          (() => {
            onNavigate('attendance');
          })
        }
      />

      {/* 2-Column Main Dashboard Body */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Left 8 Cols: Active Forms + Recent Submissions */}
        <div className="lg:col-span-8 space-y-5 lg:space-y-6">
          {/* Departmental Forms List */}
          <section className="rounded-2xl bg-white border border-slate-200/90 shadow-2xs overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-100">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900">Departmental Forms</h2>
                <p className="text-xs text-slate-500 truncate">Live collection forms linked to separate tables</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('forms')}
                className="text-xs font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                Open Studio <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {forms.length === 0 ? (
              <div className="p-7 text-center">
                <p className="text-sm font-semibold text-slate-800">No forms created yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Create your first event registration or nomination form in seconds.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('forms')}
                  className="mt-4 min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] text-white text-xs sm:text-sm font-semibold"
                >
                  Create First Form
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {forms.map((form) => {
                  const count = recordCountByFormId[form.id] || 0;
                  return (
                    <div
                      key={form.id}
                      className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 truncate">{form.title}</h3>
                        <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>{form.category}</span>
                          <span>·</span>
                          <span>Due {form.deadline || 'Open'}</span>
                          <span>·</span>
                          <span className="font-mono-tabular text-slate-700 font-semibold">
                            {count}
                            {form.maxResponses ? `/${form.maxResponses}` : ''}
                          </span>
                          <span>·</span>
                          <span
                            className={
                              form.status === 'Active'
                                ? 'text-emerald-700 font-semibold'
                                : form.status === 'Paused'
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-slate-500'
                            }
                          >
                            {form.status}
                          </span>
                        </p>
                      </div>
                      <div
                        className={`grid ${
                          onDeleteForm && !readOnly
                            ? 'grid-cols-[1fr_1fr_auto_auto]'
                            : 'grid-cols-[1fr_1fr_auto]'
                        } sm:flex items-center gap-2 shrink-0 w-full sm:w-auto`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectFormForBuilder(form.id)}
                          className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                        >
                          Launch
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectFormForRecords(form.id)}
                          className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:opacity-90 text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          View Table
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenExport(form.id)}
                          aria-label={`Export ${form.title}`}
                          title={`Export "${form.title}"`}
                          className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        {onDeleteForm && !readOnly && (
                          <button
                            type="button"
                            data-testid={`home-delete-form-${form.id}`}
                            onClick={() => setPendingDeleteFormId(form.id)}
                            aria-label={`Delete ${form.title}`}
                            title={`Delete "${form.title}"`}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-red-200/90 bg-white text-red-600 hover:bg-red-50 hover:border-red-300 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Submissions */}
          <section className="rounded-2xl bg-white border border-slate-200/90 shadow-2xs overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-100">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900">Recent Submissions</h2>
                <p className="text-xs text-slate-500 truncate">Latest student and participant entries</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('records')}
                className="text-xs font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap shrink-0"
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
                      data-testid={`home-recent-record-${rec.id}`}
                      onClick={() =>
                        onOpenRecentRecord
                          ? onOpenRecentRecord(rec)
                          : onSelectFormForRecords(rec.formId)
                      }
                      className="w-full px-4 sm:px-6 py-3.5 text-left flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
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

        {/* Right 4 Cols: Cloud Sync Session + Pinned Admin Notes */}
        <div className="lg:col-span-4 space-y-5">
          {/* Live Cloud Workspace & Admin Session */}
          <section className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-5 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">Live Cloud Workspace</h2>
              <Cloud className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            </div>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Forms, mobile submissions, contacts, and notes stay synced across all authorized devices in real time.
            </p>
            <div className="mt-3.5 space-y-2.5">
              <div className="rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] p-3 flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-[var(--brand-text-on-soft)] shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 truncate">
                    {workspaceUser?.displayName || settings.adminName || 'Admin Account'}
                  </p>
                  <p className="text-xs text-slate-600 truncate">
                    {workspaceUser?.email || 'Authenticated Session'}
                  </p>
                  <p className="text-[11px] text-emerald-700 font-medium mt-0.5">
                    {lastCloudSyncLabel
                      ? `Synced · ${lastCloudSyncLabel}`
                      : 'Real-time cloud sync active'}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {onSyncCloud && (
                  <button
                    type="button"
                    disabled={isSyncingCloud}
                    onClick={onSyncCloud}
                    className="min-h-[40px] px-3 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                    {isSyncingCloud ? 'Syncing…' : 'Sync Cloud'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onSignOut}
                  className={`min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    onSyncCloud ? '' : 'col-span-2'
                  }`}
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  Sign Out
                </button>
              </div>
            </div>
          </section>

          {/* Student Queries Inbox (?query=...) Quick Access Card */}
          <section
            data-testid="home-student-queries-card"
            className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-5 shadow-2xs"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  Student Queries Inbox
                </h2>
                {openStudentQueries.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono-tabular shrink-0">
                    {openStudentQueries.length} open
                  </span>
                )}
              </div>
              <button
                type="button"
                data-testid="home-open-queries-btn"
                onClick={() => (onOpenQueriesInbox ? onOpenQueriesInbox() : onNavigate('queries'))}
                className="text-xs font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap shrink-0"
              >
                Open Inbox
              </button>
            </div>
            {openStudentQueries.length === 0 ? (
              <div className="space-y-2.5">
                <p className="text-xs text-slate-500 leading-relaxed">
                  Questions submitted by students through your form query links (<span className="font-mono-tabular">?query=...</span>) appear right here and in the top-level Queries tab.
                </p>
                <button
                  type="button"
                  onClick={() => (onOpenQueriesInbox ? onOpenQueriesInbox() : onNavigate('queries'))}
                  className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                >
                  <Inbox className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  View All Queries &amp; Email Logs
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {openStudentQueries.slice(0, 3).map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() =>
                      onOpenQueriesInbox ? onOpenQueriesInbox(q) : onNavigate('queries')
                    }
                    className="w-full text-left rounded-xl border border-rose-200/80 bg-rose-50/40 hover:bg-rose-50 p-3 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {q.senderName || 'Student'}
                      </p>
                      <span className="text-[10px] font-mono-tabular text-slate-500 shrink-0">
                        {new Date(q.updatedAt || q.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="text-[11px] font-medium text-[var(--brand-primary)] truncate mt-0.5">
                      {q.formTitle}
                    </p>
                    <p className="text-xs text-slate-600 line-clamp-2 mt-1 leading-snug">
                      {q.bodyText}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Pinned Admin Notes */}
          <section className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-5 shadow-2xs">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm sm:text-base font-bold text-slate-900">Pinned Notes</h2>
              <button
                type="button"
                onClick={onOpenNotesTool}
                className="text-xs font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap"
              >
                All Notes
              </button>
            </div>
            {pinnedNotes.length === 0 ? (
              <p className="text-xs text-slate-500">Pin meeting minutes or deadlines from the Tools tab.</p>
            ) : (
              <div className="space-y-2.5">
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
                    <button
                      key={note.id}
                      type="button"
                      onClick={onOpenNotesTool}
                      className={`w-full text-left rounded-xl border p-3 hover:opacity-95 transition-opacity ${bgClass}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-xs sm:text-sm font-semibold text-slate-900">{note.title}</h3>
                        <Pin className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      </div>
                      <p className="text-xs text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                        {note.content}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1.5 font-mono-tabular">
                        {note.dueDate ? `Due ${note.dueDate}` : 'No due date'}
                        {note.checklist.length > 0
                          ? ` · ${doneCount}/${note.checklist.length} tasks done`
                          : ''}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteForm)}
        title={pendingDeleteSummary.title}
        description={pendingDeleteSummary.description}
        details={pendingDeleteSummary.details}
        confirmLabel="Delete Form"
        destructive
        onConfirm={() => {
          const targetId = pendingDeleteForm?.id;
          setPendingDeleteFormId(null);
          if (targetId && onDeleteForm) {
            onDeleteForm(targetId);
          }
        }}
        onCancel={() => setPendingDeleteFormId(null)}
      />
    </div>
  );
};

export const HomeView = React.memo(HomeViewInner);

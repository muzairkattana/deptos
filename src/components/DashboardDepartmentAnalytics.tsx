import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Building2,
  CheckCircle2,
  ClipboardList,
  Download,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import type { DeptForm, FormRecord } from '../types';
import {
  buildDepartmentSummaryCsv,
  computeDepartmentAnalytics,
  type DepartmentSortMode,
} from '../utils/departmentAnalytics';
import { saveOrShareBlob } from '../utils/mobileFileShare';

export interface DashboardRecordsDrillOptions {
  departmentName?: string;
  attendanceFilter?: 'All' | 'Present' | 'Absent';
  groupByDepartment?: boolean;
  explanation?: string;
}

export interface DashboardAttendanceDrillOptions {
  departmentName?: string;
  attendanceFilter?: 'all' | 'present' | 'absent';
  groupByDepartment?: boolean;
  explanation?: string;
}

interface DashboardDepartmentAnalyticsProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId?: string;
  onSelectForm?: (formId: string) => void;
  onOpenDepartmentRecords?: (
    formId: string | null,
    departmentKey: string | null,
    options?: DashboardRecordsDrillOptions
  ) => void;
  onOpenDepartmentAttendance?: (
    formId: string | null,
    departmentKey: string | null,
    options?: DashboardAttendanceDrillOptions
  ) => void;
}

export const DashboardDepartmentAnalytics: React.FC<DashboardDepartmentAnalyticsProps> = ({
  forms,
  records,
  selectedFormId,
  onSelectForm,
  onOpenDepartmentRecords,
  onOpenDepartmentAttendance,
}) => {
  const [selectedScopeFormId, setSelectedScopeFormId] = useState<string>(
    selectedFormId && forms.some((f) => f.id === selectedFormId) ? selectedFormId : 'ALL'
  );
  const [sortMode, setSortMode] = useState<DepartmentSortMode>('strength-desc');

  useEffect(() => {
    if (selectedFormId && forms.some((f) => f.id === selectedFormId)) {
      setSelectedScopeFormId(selectedFormId);
    } else if (!selectedFormId && selectedScopeFormId !== 'ALL') {
      setSelectedScopeFormId('ALL');
    }
  }, [selectedFormId, forms]);

  const scopedRecords = useMemo(() => {
    if (selectedScopeFormId === 'ALL') return records;
    return records.filter((r) => r.formId === selectedScopeFormId);
  }, [records, selectedScopeFormId]);

  const activeScopeForm = useMemo(
    () =>
      selectedScopeFormId === 'ALL'
        ? null
        : forms.find((f) => f.id === selectedScopeFormId) || null,
    [forms, selectedScopeFormId]
  );

  const summary = useMemo(
    () =>
      computeDepartmentAnalytics(
        scopedRecords,
        activeScopeForm ?? forms,
        { sortMode }
      ),
    [scopedRecords, activeScopeForm, forms, sortMode]
  );

  const { departments, totals } = summary;
  const maxDeptStrength = useMemo(
    () => Math.max(1, ...departments.map((d) => d.strength)),
    [departments]
  );

  const scopeLabel = activeScopeForm ? activeScopeForm.title : 'All Workspace Forms';

  const handleExportCsv = async () => {
    if (totals.totalStrength === 0) return;
    const csv = buildDepartmentSummaryCsv(summary, scopeLabel);
    const slug = scopeLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 36);
    const fileName = `${slug || 'workspace'}_department_analytics_${new Date().toISOString().slice(0, 10)}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    await saveOrShareBlob(blob, fileName);
  };

  const drillFormId = activeScopeForm?.id ?? forms[0]?.id ?? null;

  return (
    <section
      aria-label="Department strength and attendance analytics"
      data-testid="dashboard-department-analytics"
      className="rounded-2xl bg-white border border-slate-200/90 shadow-2xs overflow-hidden"
    >
      {/* Top Executive Analytics Header */}
      <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--brand-primary)]">
            <BarChart3 className="w-3.5 h-3.5 shrink-0" />
            <span>Department Strength &amp; Attendance Analytics</span>
          </div>
          <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 tracking-tight">
            Student Distribution &amp; Attendance by Department
          </h2>
          <p className="text-xs text-slate-500">
            Unified department-wise overview showing total student strength, present check-ins, and absent counts across{' '}
            <span className="font-semibold text-slate-700">{scopeLabel}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto lg:shrink-0 min-w-0">
          {forms.length > 0 && (
            <select
              aria-label="Filter dashboard analytics by form"
              data-testid="dashboard-analytics-form-select"
              value={selectedScopeFormId}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedScopeFormId(next);
                if (next !== 'ALL' && onSelectForm) {
                  onSelectForm(next);
                }
              }}
              className="w-full sm:w-auto max-w-full sm:max-w-[240px] min-w-0 min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white text-xs font-semibold text-slate-800 truncate transition-colors"
            >
              <option value="ALL">All Forms ({records.length} Students)</option>
              {forms.map((f) => {
                const count = records.filter((r) => r.formId === f.id).length;
                return (
                  <option key={f.id} value={f.id}>
                    {f.title} ({count})
                  </option>
                );
              })}
            </select>
          )}

          {departments.length > 1 && (
            <select
              aria-label="Sort department analytics"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as DepartmentSortMode)}
              className="flex-1 sm:flex-none min-w-0 max-w-full min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white text-xs font-semibold text-slate-700 truncate transition-colors"
            >
              <option value="strength-desc">By Strength</option>
              <option value="attendance-desc">Highest Attendance</option>
              <option value="absent-desc">Most Absent</option>
              <option value="name-asc">Name (A–Z)</option>
            </select>
          )}

          {totals.totalStrength > 0 && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Export CSV</span>
            </button>
          )}
        </div>
      </div>

      {totals.totalStrength === 0 ? (
        <div className="px-6 py-10 text-center space-y-2">
          <Building2 className="w-9 h-9 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            No student records in this scope yet
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Once students register through your forms or attendance sheets, department-wise strength, present counts, and attendance rates will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {/* 4-Column Interactive Hairline KPI Summary Strip (1-Click Quick-View Auto-Filters) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-100 bg-slate-50/40">
            <button
              type="button"
              data-testid="dashboard-kpi-total-strength"
              onClick={() =>
                onOpenDepartmentRecords?.(drillFormId, null, {
                  groupByDepartment: true,
                  explanation: `Quick view: All ${totals.totalStrength} students grouped by department`,
                })
              }
              className="text-left px-3.5 sm:px-6 py-3.5 hover:bg-white/90 transition-colors group"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <span className="truncate">Total Strength</span>
                <Users className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
              </div>
              <p
                data-testid="dashboard-analytics-total-strength"
                className="font-display font-mono-tabular fluid-kpi-value font-extrabold text-slate-900 mt-1 leading-none group-hover:text-[var(--brand-primary)] transition-colors"
              >
                {totals.totalStrength}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 truncate">
                Across{' '}
                <strong className="font-mono-tabular font-semibold text-slate-700">
                  {totals.departmentCount}
                </strong>{' '}
                {totals.departmentCount === 1 ? 'department' : 'departments'}
              </p>
            </button>

            <button
              type="button"
              data-testid="dashboard-kpi-present"
              onClick={() =>
                onOpenDepartmentAttendance?.(drillFormId, null, {
                  attendanceFilter: 'present',
                  explanation: `Quick view: ${totals.totalPresent} Present check-ins`,
                })
              }
              className="text-left px-3.5 sm:px-6 py-3.5 hover:bg-emerald-50/50 transition-colors group"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                <span className="truncate">Present</span>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              </div>
              <p
                data-testid="dashboard-analytics-total-present"
                className="font-display font-mono-tabular fluid-kpi-value font-extrabold text-emerald-700 mt-1 leading-none"
              >
                {totals.totalPresent}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 font-mono-tabular truncate">
                {totals.overallAttendanceRate}% checked in
              </p>
            </button>

            <button
              type="button"
              data-testid="dashboard-kpi-absent"
              onClick={() =>
                onOpenDepartmentAttendance?.(drillFormId, null, {
                  attendanceFilter: 'absent',
                  explanation: `Quick view: ${totals.totalAbsent} Absent / Not present`,
                })
              }
              className="text-left px-3.5 sm:px-6 py-3.5 hover:bg-amber-50/50 transition-colors group"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-amber-700">
                <span className="truncate">Absent / Not Present</span>
                <UserMinus className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              </div>
              <p
                data-testid="dashboard-analytics-total-absent"
                className={`font-display font-mono-tabular fluid-kpi-value font-extrabold mt-1 leading-none ${
                  totals.totalAbsent > 0 ? 'text-amber-700' : 'text-slate-400'
                }`}
              >
                {totals.totalAbsent}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 font-mono-tabular truncate">
                {totals.totalStrength > 0
                  ? `${Math.max(0, 100 - totals.overallAttendanceRate)}% not marked present`
                  : '0%'}
              </p>
            </button>

            <button
              type="button"
              data-testid="dashboard-kpi-rate"
              onClick={() =>
                onOpenDepartmentAttendance?.(drillFormId, null, {
                  attendanceFilter: 'all',
                  groupByDepartment: true,
                  explanation: `Quick view: Department-wise attendance (${totals.overallAttendanceRate}% overall)`,
                })
              }
              className="text-left px-3.5 sm:px-6 py-3.5 hover:bg-white/90 transition-colors group"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <span className="truncate">Attendance Rate</span>
                <span className="font-mono-tabular text-xs font-bold text-emerald-700 shrink-0">
                  {totals.overallAttendanceRate}%
                </span>
              </div>
              <div className="mt-2.5 h-2 w-full rounded-sm bg-slate-200/75 overflow-hidden flex">
                <div
                  className="h-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${totals.overallAttendanceRate}%` }}
                />
                <div
                  className="h-full bg-amber-300/80 transition-all duration-300"
                  style={{ width: `${Math.max(0, 100 - totals.overallAttendanceRate)}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 truncate">
                {totals.topStrengthDepartment
                  ? `Top strength: ${totals.topStrengthDepartment.name}`
                  : 'Attendance breakdown'}
              </p>
            </button>
          </div>

          {/* Main Visual Analytics Grid: Proportional Bar Chart + Comparative Department Table */}
          <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-slate-100">
            {/* LEFT 7 COLS: Visual Department Strength & Attendance Bar Chart */}
            <div className="xl:col-span-7 p-4 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Strength vs. Attendance Distribution
                </h3>
                <div className="flex items-center gap-4 text-[11px] font-medium text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-emerald-600 inline-block" />
                    <span>Present</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-amber-300 inline-block" />
                    <span>Absent</span>
                  </span>
                </div>
              </div>

              <div className="space-y-3.5" data-testid="dashboard-department-bars">
                {departments.map((dept) => {
                  const barTotalWidthPct = Math.max(
                    8,
                    Math.round((dept.strength / maxDeptStrength) * 100)
                  );
                  const presentInsidePct =
                    dept.strength > 0 ? Math.round((dept.present / dept.strength) * 100) : 0;
                  const absentInsidePct = Math.max(0, 100 - presentInsidePct);

                  return (
                    <div
                      key={dept.key}
                      className="group space-y-1.5 rounded-xl p-2 -mx-2 hover:bg-slate-50/90 transition-colors"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-7 h-6 rounded-md border font-mono-tabular text-[10px] font-extrabold flex items-center justify-center shrink-0 ${dept.colorTokens.codeBgClass}`}
                          >
                            {dept.shortCode}
                          </span>
                          <span className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">
                            {dept.name}
                          </span>
                          <span className="text-[11px] font-mono-tabular text-slate-400 shrink-0">
                            ({dept.sharePercent}%)
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono-tabular shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDepartmentRecords?.(drillFormId, dept.key, {
                                departmentName: dept.name,
                              })
                            }
                            className="text-slate-700 font-semibold hover:text-[var(--brand-primary)] hover:underline"
                          >
                            Strength {dept.strength}
                          </button>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDepartmentAttendance?.(drillFormId, dept.key, {
                                departmentName: dept.name,
                                attendanceFilter: 'present',
                              })
                            }
                            className="text-emerald-700 font-semibold hover:underline"
                          >
                            {dept.present} Present
                          </button>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDepartmentAttendance?.(drillFormId, dept.key, {
                                departmentName: dept.name,
                                attendanceFilter: 'absent',
                              })
                            }
                            className={
                              dept.absent > 0
                                ? 'text-amber-700 font-semibold hover:underline'
                                : 'text-slate-400 hover:underline'
                            }
                          >
                            {dept.absent} Absent
                          </button>
                        </div>
                      </div>

                      {/* Proportional Horizontal Stacked Bar */}
                      <div className="flex items-center gap-3">
                        <div className="flex-1 h-3 rounded-sm bg-slate-100 overflow-hidden">
                          <div
                            className="h-full flex rounded-sm overflow-hidden transition-all duration-300"
                            style={{ width: `${barTotalWidthPct}%` }}
                          >
                            {dept.present > 0 && (
                              <div
                                className="h-full bg-emerald-600"
                                style={{ width: `${presentInsidePct}%` }}
                                title={`${dept.name}: ${dept.present} Present`}
                              />
                            )}
                            {dept.absent > 0 && (
                              <div
                                className="h-full bg-amber-300"
                                style={{ width: `${absentInsidePct}%` }}
                                title={`${dept.name}: ${dept.absent} Absent`}
                              />
                            )}
                          </div>
                        </div>
                        <span className="font-mono-tabular text-xs font-bold text-slate-800 w-10 text-right shrink-0">
                          {dept.attendanceRate}%
                        </span>
                      </div>

                      {/* Quick Drill-Down Links */}
                      {(onOpenDepartmentRecords || onOpenDepartmentAttendance) && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px]">
                          {onOpenDepartmentRecords && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenDepartmentRecords(drillFormId, dept.key, {
                                  departmentName: dept.name,
                                })
                              }
                              className="font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1"
                            >
                              <ClipboardList className="w-3 h-3" />
                              <span>View Students</span>
                            </button>
                          )}
                          {onOpenDepartmentAttendance && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenDepartmentAttendance(drillFormId, dept.key, {
                                  departmentName: dept.name,
                                })
                              }
                              className="font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1"
                            >
                              <UserCheck className="w-3 h-3" />
                              <span>Attendance</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* RIGHT 5 COLS: Formal Department Attendance Ledger & Executive Highlights */}
            <div className="xl:col-span-5 p-4 sm:p-6 flex flex-col justify-between gap-4 bg-slate-50/25">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Department Attendance Ledger
                  </h3>
                  <span className="text-[11px] font-mono-tabular text-slate-500">
                    {departments.length} {departments.length === 1 ? 'Dept' : 'Depts'}
                  </span>
                </div>

                <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                          <th className="px-3 py-2">Dept</th>
                          <th className="px-2 py-2 text-right">Strength</th>
                          <th className="px-2 py-2 text-right text-emerald-700">Present</th>
                          <th className="px-2 py-2 text-right text-amber-700">Absent</th>
                          <th className="px-3 py-2 text-right">Rate</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {departments.map((dept) => (
                          <tr
                            key={dept.key}
                            onClick={() =>
                              onOpenDepartmentAttendance?.(drillFormId, dept.key, {
                                departmentName: dept.name,
                              })
                            }
                            className="hover:bg-slate-50 cursor-pointer transition-colors"
                          >
                            <td className="px-3 py-2 font-semibold text-slate-900 max-w-[140px] truncate" title={dept.name}>
                              {dept.name}
                            </td>
                            <td className="px-2 py-2 text-right font-mono-tabular font-bold text-slate-900">
                              {dept.strength}
                            </td>
                            <td className="px-2 py-2 text-right font-mono-tabular font-bold text-emerald-700">
                              {dept.present}
                            </td>
                            <td
                              className={`px-2 py-2 text-right font-mono-tabular font-bold ${
                                dept.absent > 0 ? 'text-amber-700' : 'text-slate-400'
                              }`}
                            >
                              {dept.absent}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-tabular font-semibold text-slate-700">
                              {dept.attendanceRate}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr
                          onClick={() =>
                            onOpenDepartmentAttendance?.(drillFormId, null, {
                              groupByDepartment: true,
                              explanation: 'Quick view: All departments attendance summary',
                            })
                          }
                          className="bg-slate-50 hover:bg-slate-100/80 cursor-pointer border-t border-slate-200 font-bold text-slate-900 transition-colors"
                        >
                          <td className="px-3 py-2">Total</td>
                          <td className="px-2 py-2 text-right font-mono-tabular">
                            {totals.totalStrength}
                          </td>
                          <td className="px-2 py-2 text-right font-mono-tabular text-emerald-700">
                            {totals.totalPresent}
                          </td>
                          <td className="px-2 py-2 text-right font-mono-tabular text-amber-700">
                            {totals.totalAbsent}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-tabular">
                            {totals.overallAttendanceRate}%
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              </div>

              {/* Clean Executive Insights + Direct Navigation */}
              <div className="space-y-3 pt-2 border-t border-slate-200/70">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  {totals.topStrengthDepartment && (
                    <button
                      type="button"
                      data-testid="dashboard-insight-top-strength"
                      onClick={() =>
                        onOpenDepartmentRecords?.(
                          drillFormId,
                          totals.topStrengthDepartment!.key,
                          {
                            departmentName: totals.topStrengthDepartment!.name,
                            explanation: `Quick view: Highest strength — ${totals.topStrengthDepartment!.name}`,
                          }
                        )
                      }
                      className="text-left rounded-xl border border-slate-200/80 hover:border-[var(--brand-primary)]/50 bg-white px-3 py-2.5 transition-colors active:scale-[0.99]"
                    >
                      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                        Highest Strength
                      </p>
                      <p className="mt-0.5 font-bold text-slate-900 truncate">
                        {totals.topStrengthDepartment.name}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono-tabular">
                        {totals.topStrengthDepartment.strength} students ·{' '}
                        {totals.topStrengthDepartment.sharePercent}% share
                      </p>
                    </button>
                  )}

                  {totals.topAttendanceDepartment && (
                    <button
                      type="button"
                      data-testid="dashboard-insight-top-attendance"
                      onClick={() =>
                        onOpenDepartmentAttendance?.(
                          drillFormId,
                          totals.topAttendanceDepartment!.key,
                          {
                            departmentName: totals.topAttendanceDepartment!.name,
                            attendanceFilter: 'present',
                            explanation: `Quick view: Highest attendance — ${totals.topAttendanceDepartment!.name}`,
                          }
                        )
                      }
                      className="text-left rounded-xl border border-slate-200/80 hover:border-emerald-300 bg-white px-3 py-2.5 transition-colors active:scale-[0.99]"
                    >
                      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-700">
                        Highest Attendance
                      </p>
                      <p className="mt-0.5 font-bold text-slate-900 truncate">
                        {totals.topAttendanceDepartment.name}
                      </p>
                      <p className="text-[11px] text-emerald-700 font-mono-tabular font-semibold">
                        {totals.topAttendanceDepartment.attendanceRate}% (
                        {totals.topAttendanceDepartment.present}/
                        {totals.topAttendanceDepartment.strength} present)
                      </p>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {onOpenDepartmentRecords && (
                    <button
                      type="button"
                      onClick={() => onOpenDepartmentRecords(drillFormId, null)}
                      className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <span>Open Records</span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                    </button>
                  )}
                  {onOpenDepartmentAttendance && (
                    <button
                      type="button"
                      onClick={() => onOpenDepartmentAttendance(drillFormId, null)}
                      className="min-h-[40px] px-3 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <span>Open Attendance</span>
                      <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

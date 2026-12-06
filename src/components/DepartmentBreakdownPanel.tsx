import React, { useState } from 'react';
import {
  Building2,
  ChevronDown,
  ChevronUp,
  Download,
  Layers,
  LayoutGrid,
  Table2,
  X,
} from 'lucide-react';
import {
  buildDepartmentSummaryCsv,
  sortDepartmentMetrics,
  type DepartmentAnalyticsSummary,
  type DepartmentMetric,
  type DepartmentSortMode,
} from '../utils/departmentAnalytics';
import { saveOrShareBlob } from '../utils/mobileFileShare';

interface DepartmentBreakdownPanelProps {
  variant: 'records' | 'attendance';
  summary: DepartmentAnalyticsSummary;
  scopeLabel?: string;
  selectedDepartmentKey: string | null;
  onSelectDepartment: (departmentKey: string | null) => void;
  groupByDepartment: boolean;
  onToggleGroupByDepartment: () => void;
  onToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export const DepartmentBreakdownPanel: React.FC<DepartmentBreakdownPanelProps> = ({
  variant,
  summary,
  scopeLabel = 'Active Form',
  selectedDepartmentKey,
  onSelectDepartment,
  groupByDepartment,
  onToggleGroupByDepartment,
  onToast,
}) => {
  const [displayLayout, setDisplayLayout] = useState<'cards' | 'table'>('cards');
  const [sortMode, setSortMode] = useState<DepartmentSortMode>('strength-desc');
  const [collapsed, setCollapsed] = useState(false);

  const { totals } = summary;
  const sortedDepartments = sortDepartmentMetrics(summary.departments, sortMode);

  if (totals.totalStrength === 0 || sortedDepartments.length === 0) {
    return null;
  }

  const selectedDept: DepartmentMetric | null = selectedDepartmentKey
    ? sortedDepartments.find((d) => d.key === selectedDepartmentKey) || null
    : null;

  const handleExportSummaryCsv = async () => {
    const csv = buildDepartmentSummaryCsv(summary, scopeLabel);
    const slug = scopeLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 36);
    const fileName = `${slug || 'form'}_department_summary_${new Date().toISOString().slice(0, 10)}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    await saveOrShareBlob(blob, fileName);
    onToast?.(`Department summary CSV exported (${sortedDepartments.length} departments).`, 'success');
  };

  return (
    <section
      aria-label={
        variant === 'attendance'
          ? 'Department-wise attendance breakdown'
          : 'Department-wise student breakdown'
      }
      data-testid={`department-breakdown-panel-${variant}`}
      className="rounded-2xl bg-white border border-slate-200/90 shadow-2xs overflow-hidden"
    >
      {/* Formal Header Row */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Building2 className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            <h2 className="font-display text-sm sm:text-[15px] font-bold text-slate-900 tracking-tight">
              {variant === 'attendance'
                ? 'Department-Wise Attendance Breakdown'
                : 'Department-Wise Student & Attendance Highlights'}
            </h2>
            {selectedDept && (
              <button
                type="button"
                data-testid={`dept-clear-filter-${variant}`}
                onClick={() => onSelectDepartment(null)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand-primary)] hover:underline ml-1"
              >
                <span>Filtered: {selectedDept.name}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <p className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono-tabular font-semibold text-slate-800">
              {totals.departmentCount} {totals.departmentCount === 1 ? 'Department' : 'Departments'}
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Strength:{' '}
              <strong className="font-mono-tabular font-semibold text-slate-900">
                {totals.totalStrength}
              </strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="text-emerald-700">
              Present:{' '}
              <strong className="font-mono-tabular font-semibold">{totals.totalPresent}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className={totals.totalAbsent > 0 ? 'text-amber-700' : 'text-slate-500'}>
              Absent:{' '}
              <strong className="font-mono-tabular font-semibold">{totals.totalAbsent}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono-tabular font-semibold text-slate-800">
              {totals.overallAttendanceRate}% Attendance
            </span>
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Group by Department Toggle */}
          <button
            type="button"
            data-testid={`toggle-group-by-dept-${variant}`}
            aria-pressed={groupByDepartment}
            onClick={onToggleGroupByDepartment}
            className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              groupByDepartment
                ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white shadow-2xs'
                : 'bg-white border-slate-200 text-slate-700 hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)]'
            }`}
          >
            <Layers className="w-3.5 h-3.5 shrink-0" />
            <span>{groupByDepartment ? 'Grouped by Dept' : 'Group by Dept'}</span>
          </button>

          {!collapsed && sortedDepartments.length > 1 && (
            <select
              aria-label="Sort departments"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as DepartmentSortMode)}
              className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white text-xs font-semibold text-slate-700 transition-colors"
            >
              <option value="strength-desc">Sort: Strength</option>
              <option value="attendance-desc">Sort: Highest Attendance</option>
              <option value="absent-desc">Sort: Most Absent</option>
              <option value="name-asc">Sort: Name (A–Z)</option>
            </select>
          )}

          {!collapsed && (
            <div
              role="group"
              aria-label="Department summary layout"
              className="inline-flex p-0.5 rounded-xl bg-slate-100 border border-slate-200/70"
            >
              <button
                type="button"
                onClick={() => setDisplayLayout('cards')}
                aria-label="Department cards view"
                aria-pressed={displayLayout === 'cards'}
                className={`min-h-[34px] min-w-[34px] px-2 flex items-center justify-center rounded-lg text-xs font-semibold transition-colors ${
                  displayLayout === 'cards'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDisplayLayout('table')}
                aria-label="Department ledger table view"
                aria-pressed={displayLayout === 'table'}
                className={`min-h-[34px] min-w-[34px] px-2 flex items-center justify-center rounded-lg text-xs font-semibold transition-colors ${
                  displayLayout === 'table'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleExportSummaryCsv()}
            aria-label="Export department summary CSV"
            title="Download department strength & attendance CSV"
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Summary CSV</span>
          </button>

          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand department breakdown' : 'Collapse department breakdown'}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors"
          >
            {collapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Expandable Body */}
      {!collapsed && (
        <div className="p-3.5 sm:p-4 bg-slate-50/45 space-y-3">
          {/* Quick "All Departments" Reset Strip when a filter is active */}
          {selectedDept && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-xs">
              <span className="text-slate-800">
                Showing students from{' '}
                <strong className="font-bold text-slate-950">{selectedDept.name}</strong> (
                <span className="font-mono-tabular font-semibold">{selectedDept.strength}</span>{' '}
                strength ·{' '}
                <span className="font-mono-tabular font-semibold text-emerald-700">
                  {selectedDept.present} present
                </span>{' '}
                ·{' '}
                <span className="font-mono-tabular font-semibold text-amber-700">
                  {selectedDept.absent} absent
                </span>
                )
              </span>
              <button
                type="button"
                onClick={() => onSelectDepartment(null)}
                className="font-semibold text-[var(--brand-primary)] hover:underline whitespace-nowrap"
              >
                Show All Departments
              </button>
            </div>
          )}

          {displayLayout === 'cards' ? (
            <div
              data-testid={`department-cards-grid-${variant}`}
              className={`grid gap-2.5 ${
                sortedDepartments.length === 1
                  ? 'grid-cols-1 max-w-md'
                  : sortedDepartments.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : sortedDepartments.length === 3
                      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
              }`}
            >
              {sortedDepartments.map((dept) => {
                const isSelected = selectedDepartmentKey === dept.key;
                return (
                  <button
                    key={dept.key}
                    type="button"
                    data-testid={`dept-highlight-card-${variant}-${dept.shortCode.toLowerCase()}`}
                    aria-pressed={isSelected}
                    onClick={() => onSelectDepartment(isSelected ? null : dept.key)}
                    className={`text-left rounded-xl border p-3.5 transition-all min-w-0 ${
                      isSelected
                        ? 'bg-white border-[var(--brand-primary)] ring-1 ring-[var(--brand-primary)]/30 shadow-xs'
                        : 'bg-white border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/40'
                    }`}
                  >
                    {/* Top: Code Monogram + Department Name + Attendance % */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-9 h-9 rounded-lg border font-mono-tabular text-[11px] font-extrabold tracking-tight flex items-center justify-center shrink-0 ${dept.colorTokens.codeBgClass}`}
                        >
                          {dept.shortCode}
                        </span>
                        <div className="min-w-0">
                          <p
                            title={dept.name}
                            className="text-xs sm:text-[13px] font-bold text-slate-900 leading-snug truncate"
                          >
                            {dept.name}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono-tabular">
                            {dept.sharePercent}% of total
                          </p>
                        </div>
                      </div>
                      <span
                        className={`font-mono-tabular text-sm font-bold shrink-0 ${
                          dept.attendanceRate >= 75
                            ? 'text-emerald-700'
                            : dept.attendanceRate >= 40
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {dept.attendanceRate}%
                      </span>
                    </div>

                    {/* 3-Column Tabular Metrics: Strength | Present | Absent */}
                    <div className="mt-3 pt-2.5 border-t border-slate-100 grid grid-cols-3 divide-x divide-slate-100">
                      <div className="pr-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Strength
                        </p>
                        <p className="font-mono-tabular text-base font-bold text-slate-900 mt-0.5 leading-none">
                          {dept.strength}
                        </p>
                      </div>
                      <div className="px-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700">
                          Present
                        </p>
                        <p className="font-mono-tabular text-base font-bold text-emerald-700 mt-0.5 leading-none">
                          {dept.present}
                        </p>
                      </div>
                      <div className="pl-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-700">
                          Absent
                        </p>
                        <p
                          className={`font-mono-tabular text-base font-bold mt-0.5 leading-none ${
                            dept.absent > 0 ? 'text-amber-700' : 'text-slate-400'
                          }`}
                        >
                          {dept.absent}
                        </p>
                      </div>
                    </div>

                    {/* Crisp Proportional Attendance Bar */}
                    <div className="mt-2.5 space-y-1">
                      <div
                        className="h-1.5 w-full rounded-sm bg-slate-100 overflow-hidden flex"
                        role="img"
                        aria-label={`${dept.name}: ${dept.present} present, ${dept.absent} absent out of ${dept.strength}`}
                      >
                        {dept.present > 0 && (
                          <div
                            className="h-full bg-emerald-600 transition-all duration-300"
                            style={{ width: `${dept.attendanceRate}%` }}
                          />
                        )}
                        {dept.absent > 0 && (
                          <div
                            className="h-full bg-amber-300/80 transition-all duration-300"
                            style={{ width: `${Math.max(0, 100 - dept.attendanceRate)}%` }}
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] text-slate-500 font-mono-tabular">
                        <span>
                          {variant === 'records'
                            ? `${dept.verified} verified · ${dept.pending + dept.flagged} review`
                            : dept.present > 0
                              ? `${dept.qrCheckIns} QR · ${dept.manualCheckIns} Manual`
                              : 'No check-ins yet'}
                        </span>
                        <span className="font-sans font-semibold text-[var(--brand-primary)]">
                          {isSelected ? 'Selected' : 'Filter'}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            /* Formal Comparative Ledger Table */
            <div className="rounded-xl bg-white border border-slate-200/90 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="px-3.5 py-2.5">Department</th>
                      <th className="px-3 py-2.5 text-right">Strength</th>
                      <th className="px-3 py-2.5 text-right text-emerald-700">Present</th>
                      <th className="px-3 py-2.5 text-right text-amber-700">Absent</th>
                      <th className="px-3 py-2.5 w-44">Attendance Rate</th>
                      <th className="px-3.5 py-2.5 text-right">Share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sortedDepartments.map((dept) => {
                      const isSelected = selectedDepartmentKey === dept.key;
                      return (
                        <tr
                          key={dept.key}
                          onClick={() => onSelectDepartment(isSelected ? null : dept.key)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-[var(--brand-soft-bg)]/80' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-7 h-7 rounded-md border font-mono-tabular text-[10px] font-bold flex items-center justify-center shrink-0 ${dept.colorTokens.codeBgClass}`}
                              >
                                {dept.shortCode}
                              </span>
                              <span className="font-semibold text-slate-900 truncate">
                                {dept.name}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono-tabular font-bold text-slate-900">
                            {dept.strength}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono-tabular font-bold text-emerald-700">
                            {dept.present}
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right font-mono-tabular font-bold ${
                              dept.absent > 0 ? 'text-amber-700' : 'text-slate-400'
                            }`}
                          >
                            {dept.absent}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 rounded-sm bg-slate-100 overflow-hidden flex">
                                <div
                                  className="h-full bg-emerald-600"
                                  style={{ width: `${dept.attendanceRate}%` }}
                                />
                                <div
                                  className="h-full bg-amber-300/80"
                                  style={{ width: `${Math.max(0, 100 - dept.attendanceRate)}%` }}
                                />
                              </div>
                              <span className="font-mono-tabular font-semibold text-slate-800 w-9 text-right">
                                {dept.attendanceRate}%
                              </span>
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono-tabular text-slate-600">
                            {dept.sharePercent}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50/90 border-t border-slate-200 font-bold text-slate-900">
                      <td className="px-3.5 py-2.5">
                        Total ({totals.departmentCount}{' '}
                        {totals.departmentCount === 1 ? 'Dept' : 'Depts'})
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-tabular">
                        {totals.totalStrength}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-tabular text-emerald-700">
                        {totals.totalPresent}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-tabular text-amber-700">
                        {totals.totalAbsent}
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular">
                        {totals.overallAttendanceRate}% Overall
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono-tabular">100%</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

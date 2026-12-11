import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import type { TabId, UniversityBrandingConfig } from '../types';
import {
  computeUniversityExecutiveDigest,
  type ExecutiveDigestWorkspaceInput,
} from '../utils/universityExecutiveDigest';
import {
  downloadUniversityExecutiveDigestCsv,
  downloadUniversityExecutiveDigestPdf,
} from '../services/executiveDigestExport';

interface UniversityExecutiveDigestPanelProps {
  workspaces: ExecutiveDigestWorkspaceInput[];
  branding: UniversityBrandingConfig;
  isLoading?: boolean;
  onRefresh?: () => void;
  onOpenPortal?: (portalId: string, targetTab?: TabId) => void;
  onToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const UniversityExecutiveDigestPanel: React.FC<UniversityExecutiveDigestPanelProps> = ({
  workspaces,
  branding,
  isLoading = false,
  onRefresh,
  onOpenPortal,
  onToast,
}) => {
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [conflictsOnly, setConflictsOnly] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const digest = useMemo(() => computeUniversityExecutiveDigest(workspaces), [workspaces]);

  const filteredTimeline = useMemo(() => {
    return digest.timeline.filter((ev) => {
      if (deptFilter !== 'ALL' && ev.portalId !== deptFilter) return false;
      if (conflictsOnly && !ev.hasConflict) return false;
      return true;
    });
  }, [digest.timeline, deptFilter, conflictsOnly]);

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      const name = await downloadUniversityExecutiveDigestPdf(digest, branding);
      onToast?.(`Exported Executive Digest PDF (${name}).`, 'success');
    } catch {
      onToast?.('Unable to export Executive Digest PDF right now.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const name = await downloadUniversityExecutiveDigestCsv(digest);
      onToast?.(`Exported Executive Summary CSV (${name}).`, 'success');
    } catch {
      onToast?.('Unable to export Executive Summary CSV right now.', 'error');
    }
  };

  return (
    <div data-testid="university-executive-digest" className="space-y-5">
      {/* Top Action Header */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold text-slate-900">
            University-Wide Executive Digest &amp; Campus Conflict Detector
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Consolidated cross-department event timeline, automatic venue double-booking detection, and executive semester reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onRefresh && (
            <button
              type="button"
              disabled={isLoading}
              onClick={onRefresh}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <button
            type="button"
            data-testid="export-executive-csv-btn"
            onClick={() => void handleExportCsv()}
            className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            CSV Summary
          </button>
          <button
            type="button"
            data-testid="export-executive-pdf-btn"
            disabled={exportingPdf}
            onClick={() => void handleExportPdf()}
            className="min-h-[36px] px-3.5 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingPdf ? 'Generating PDF…' : 'Executive Digest PDF'}
          </button>
        </div>
      </div>

      {/* 6-Up Interactive Cross-Department Executive KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
        <button
          type="button"
          data-testid="digest-kpi-portals"
          onClick={() => {
            setDeptFilter('ALL');
            setConflictsOnly(false);
            document
              .getElementById('digest-scorecard-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)]/50 p-3.5 transition-colors active:scale-[0.99]"
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Portals Tracked</p>
          <p className="text-xl font-bold text-slate-900 font-mono-tabular mt-1">
            {digest.totals.totalPortals}
          </p>
        </button>
        <button
          type="button"
          data-testid="digest-kpi-events"
          onClick={() => {
            setDeptFilter('ALL');
            setConflictsOnly(false);
            document
              .getElementById('digest-timeline-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-emerald-300 p-3.5 transition-colors active:scale-[0.99]"
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Campus Events</p>
          <p className="text-xl font-bold text-slate-900 font-mono-tabular mt-1">
            {digest.totals.totalForms}
          </p>
          <p className="text-[11px] text-emerald-700 font-medium truncate">{digest.totals.activeForms} active</p>
        </button>
        <button
          type="button"
          data-testid="digest-kpi-registrations"
          onClick={() => {
            document
              .getElementById('digest-scorecard-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)]/50 p-3.5 transition-colors active:scale-[0.99]"
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Registrations</p>
          <p className="text-xl font-bold text-slate-900 font-mono-tabular mt-1">
            {digest.totals.totalRegistrations}
          </p>
          <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
            {digest.totals.verificationRatePct}% verified
          </p>
        </button>
        <button
          type="button"
          data-testid="digest-kpi-attendance"
          onClick={() => {
            document
              .getElementById('digest-scorecard-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-emerald-300 p-3.5 transition-colors active:scale-[0.99]"
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Avg Attendance</p>
          <p className="text-xl font-bold text-slate-900 font-mono-tabular mt-1">
            {digest.totals.avgAttendanceRatePct}%
          </p>
          <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
            {digest.totals.totalPresentCheckIns} checked in
          </p>
        </button>
        <button
          type="button"
          data-testid="digest-kpi-fees"
          onClick={() => {
            document
              .getElementById('digest-scorecard-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-slate-300 p-3.5 transition-colors active:scale-[0.99]"
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Fees Collected</p>
          <p className="text-xl font-bold text-slate-900 font-mono-tabular mt-1 truncate">
            {digest.totals.primaryCurrency} {digest.totals.totalFeeCollected.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
            {digest.totals.totalCertificatesIssued} certs issued
          </p>
        </button>
        <button
          type="button"
          data-testid="digest-kpi-conflicts"
          onClick={() => {
            setConflictsOnly((prev) => !prev);
            document
              .getElementById('digest-timeline-section')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className={`text-left rounded-xl bg-white border p-3.5 transition-colors active:scale-[0.99] ${
            conflictsOnly
              ? 'border-rose-400 ring-1 ring-rose-300/60 bg-rose-50/30'
              : 'border-slate-200 hover:border-rose-300'
          }`}
        >
          <p className="text-[11px] font-semibold text-slate-500 truncate">Schedule Conflicts</p>
          <p
            className={`text-xl font-bold font-mono-tabular mt-1 ${
              digest.totals.highConflictCount > 0
                ? 'text-rose-700'
                : digest.totals.totalConflictCount > 0
                  ? 'text-amber-700'
                  : 'text-emerald-700'
            }`}
          >
            {digest.totals.totalConflictCount}
          </p>
          <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
            {digest.totals.highConflictCount} venue overlap
          </p>
        </button>
      </div>

      {/* Campus Schedule & Venue Conflict Detector */}
      <section
        data-testid="campus-conflict-detector"
        className="rounded-xl bg-white border border-slate-200 overflow-hidden"
      >
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Campus Venue &amp; Date Conflict Detector
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatically flags auditorium/hall double-bookings and same-day cross-department event collisions.
            </p>
          </div>
          <span className="text-xs font-mono-tabular font-semibold text-slate-600 whitespace-nowrap shrink-0">
            {digest.conflicts.length === 0
              ? '0 conflicts'
              : `${digest.conflicts.length} ${digest.conflicts.length === 1 ? 'alert' : 'alerts'}`}
          </span>
        </div>

        {digest.conflicts.length === 0 ? (
          <div className="px-4 sm:px-5 py-4 flex items-center gap-2.5 text-xs text-slate-600">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              All campus venues and event dates are clear across every department portal.
            </span>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {digest.conflicts.map((conflict) => {
              const isHigh = conflict.severity === 'high';
              return (
                <div
                  key={conflict.id}
                  className="px-4 sm:px-5 py-3.5 flex items-start gap-3 hover:bg-slate-50/70"
                >
                  {isHigh ? (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium">
                      <span className={isHigh ? 'font-bold text-rose-700' : 'font-bold text-amber-700'}>
                        {isHigh ? 'Venue Double-Booking' : 'Same-Day Crowding'}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="font-mono-tabular font-semibold text-slate-700">
                        {conflict.date}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="text-slate-600">{conflict.venue}</span>
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-slate-900 mt-0.5">
                      {conflict.title}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{conflict.detail}</p>
                    <p className="text-[11px] text-slate-500 mt-1">
                      <strong className="text-slate-700">Suggested Action:</strong>{' '}
                      {conflict.recommendation}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Unified Campus Event Timeline */}
      <section id="digest-timeline-section" className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Unified Campus Event Timeline ({filteredTimeline.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every active and scheduled event across University Portal and all Department Portals.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter campus timeline by portal"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="min-h-[34px] max-w-full sm:max-w-[220px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 truncate"
            >
              <option value="ALL">All Portals ({digest.departmentScorecards.length})</option>
              {digest.departmentScorecards.map((sc) => (
                <option key={sc.portalId} value={sc.portalId}>
                  {sc.departmentName}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={conflictsOnly}
                onChange={(e) => setConflictsOnly(e.target.checked)}
                className="rounded border-slate-300"
              />
              Conflicts only
            </label>
          </div>
        </div>

        {filteredTimeline.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No scheduled campus events match the selected filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredTimeline.slice(0, 20).map((ev) => (
              <div
                key={ev.id}
                className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium">
                    <span className="font-mono-tabular font-bold text-slate-800 inline-flex items-center gap-1">
                      <CalendarDays className="w-3 h-3 text-[var(--brand-primary)]" />
                      {ev.date || 'Date TBD'}
                    </span>
                    {ev.startTime && (
                      <>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-mono-tabular text-slate-600 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {ev.startTime}–{ev.endTime || '?'}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-semibold text-[var(--brand-text-on-soft)]">
                      {ev.departmentName}
                    </span>
                    {ev.hasConflict && (
                      <>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-bold text-rose-700">Schedule Conflict</span>
                      </>
                    )}
                  </div>

                  <p className="text-sm font-bold text-slate-900 mt-0.5 truncate">
                    {ev.title}
                    {ev.sessionLabel ? (
                      <span className="font-normal text-slate-500"> — {ev.sessionLabel}</span>
                    ) : null}
                  </p>

                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3 shrink-0" />
                      {ev.venue}
                    </span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-mono-tabular">
                      {ev.registrations} registered · {ev.attendanceRatePct}% attended
                    </span>
                  </p>
                </div>

                {onOpenPortal && (
                  <button
                    type="button"
                    onClick={() => onOpenPortal(ev.portalId, 'home')}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)] text-xs font-semibold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 self-start sm:self-center"
                  >
                    Open Portal
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Cross-Department Performance Comparison Scorecard */}
      <section id="digest-scorecard-section" className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-900">
            Cross-Department Performance Scorecard
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Side-by-side comparison of participation, verification, attendance, fees, and certificates across all portals. Click any department row to open its records.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[740px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
                <th className="py-2.5 px-4 sm:px-5">Portal / Department</th>
                <th className="py-2.5 px-3 text-right">Events</th>
                <th className="py-2.5 px-3 text-right">Registrations</th>
                <th className="py-2.5 px-3 text-right">Verified</th>
                <th className="py-2.5 px-3 text-right">Attendance</th>
                <th className="py-2.5 px-3 text-right">Fees Collected</th>
                <th className="py-2.5 px-3 text-right">Certificates</th>
                <th className="py-2.5 px-4 text-right">Conflicts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {digest.departmentScorecards.map((sc) => (
                <tr
                  key={sc.portalId}
                  onClick={() => onOpenPortal?.(sc.portalId, 'records')}
                  className={onOpenPortal ? 'hover:bg-slate-50 cursor-pointer transition-colors' : 'hover:bg-slate-50/60'}
                >
                  <td className="py-3 px-4 sm:px-5">
                    <p className="font-bold text-slate-900">{sc.departmentName}</p>
                    <p className="text-[11px] text-slate-500 font-mono-tabular">
                      {sc.shortCode} {sc.isCentralPortal ? '· University Portal' : ''}
                    </p>
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular font-semibold text-slate-800">
                    {sc.totalForms}
                    <span className="text-slate-400 font-normal"> ({sc.activeForms})</span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular font-semibold text-slate-900">
                    {sc.totalRegistrations}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular text-emerald-700 font-semibold">
                    {sc.verificationRatePct}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular text-slate-800">
                    {sc.attendanceRatePct}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular text-slate-800">
                    {digest.totals.primaryCurrency} {sc.feeCollected.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-tabular text-slate-800">
                    {sc.certificatesIssued}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular font-bold">
                    <span className={sc.conflictCount > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                      {sc.conflictCount}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

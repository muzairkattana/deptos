import React, { useMemo, useState } from 'react';
import {
  Activity,
  Clock,
  FileEdit,
  FilePlus2,
  Lock,
  LogIn,
  LogOut,
  Power,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { StaffAuditActionType, StaffAuditLogEntry, StaffRoleId } from '../types';
import {
  STAFF_ROLE_DEFINITIONS,
  filterStaffAuditLogs,
  getAuditActionLabel,
} from '../utils/staffRoles';

interface AdminAuditLogPanelProps {
  logs: StaffAuditLogEntry[];
  isRefreshing?: boolean;
  onRefresh?: () => void;
  onClearLogs?: () => void;
}

function getActionTone(action: StaffAuditActionType): {
  bg: string;
  text: string;
  border: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (action) {
    case 'portal_open':
      return {
        bg: 'bg-emerald-50',
        text: 'text-emerald-700',
        border: 'border-emerald-200',
        Icon: LogIn,
      };
    case 'portal_close':
      return {
        bg: 'bg-slate-100',
        text: 'text-slate-700',
        border: 'border-slate-200',
        Icon: LogOut,
      };
    case 'force_logout':
      return {
        bg: 'bg-red-50',
        text: 'text-red-700',
        border: 'border-red-200',
        Icon: Power,
      };
    case 'attendance_mark':
      return {
        bg: 'bg-sky-50',
        text: 'text-sky-700',
        border: 'border-sky-200',
        Icon: UserCheck,
      };
    case 'form_create':
      return {
        bg: 'bg-indigo-50',
        text: 'text-indigo-700',
        border: 'border-indigo-200',
        Icon: FilePlus2,
      };
    case 'form_edit':
      return {
        bg: 'bg-amber-50',
        text: 'text-amber-800',
        border: 'border-amber-200',
        Icon: FileEdit,
      };
    case 'form_status_change':
      return {
        bg: 'bg-rose-50',
        text: 'text-rose-700',
        border: 'border-rose-200',
        Icon: Lock,
      };
  }
}

function formatLogTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const AdminAuditLogPanel: React.FC<AdminAuditLogPanelProps> = ({
  logs,
  isRefreshing = false,
  onRefresh,
  onClearLogs,
}) => {
  const [roleFilter, setRoleFilter] = useState<'all' | StaffRoleId | 'admin'>('all');
  const [actionFilter, setActionFilter] = useState<'all' | StaffAuditActionType>('all');
  const [search, setSearch] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = useMemo(
    () =>
      filterStaffAuditLogs(logs, {
        role: roleFilter,
        action: actionFilter,
        search,
      }),
    [logs, roleFilter, actionFilter, search]
  );

  return (
    <section
      data-testid="admin-audit-log-section"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
    >
      <div className="border-b border-slate-100 pb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--brand-primary)]" />
            5. Staff Activity &amp; Portal Audit Log
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tracks exact timestamps when staff open or close a portal, create/edit/close forms, or mark student attendance (QR &amp; manual).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          {onClearLogs && logs.length > 0 && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="min-h-[36px] px-3 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Log
            </button>
          )}
          {onClearLogs && confirmClear && (
            <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-xl px-2.5 py-1">
              <span className="text-[11px] font-semibold text-red-700">Clear all?</span>
              <button
                type="button"
                onClick={() => {
                  onClearLogs();
                  setConfirmClear(false);
                }}
                className="px-2 py-1 rounded-lg bg-red-600 text-white text-[11px] font-semibold"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-medium text-slate-700"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Filters Row */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
        <div className="sm:col-span-5 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="Search activity logs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search person, student, form, or action..."
            className="w-full min-h-[40px] pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs text-slate-900"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear log search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="Filter logs by action"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value as 'all' | StaffAuditActionType)}
          className="sm:col-span-4 min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
        >
          <option value="all">All Actions ({logs.length})</option>
          <option value="portal_open">Portal Opened</option>
          <option value="portal_close">Portal Closed</option>
          <option value="force_logout">Remote Device Logout</option>
          <option value="attendance_mark">Attendance Marked</option>
          <option value="form_create">Form Created</option>
          <option value="form_edit">Form Edited</option>
          <option value="form_status_change">Form Opened / Paused / Closed</option>
        </select>

        <select
          aria-label="Filter logs by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | StaffRoleId | 'admin')}
          className="sm:col-span-3 min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
        >
          <option value="all">All Roles</option>
          <option value="attendance_officer">Attendance Officer</option>
          <option value="form_creator">Form Creator</option>
          <option value="event_coordinator">Attendance + Form Creator</option>
        </select>
      </div>

      {/* Log Feed */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center text-xs text-slate-500">
          {logs.length === 0
            ? 'No staff portal activity recorded yet. When delegated staff sign in, take attendance, or create/edit/close forms, every timestamped event will appear here automatically.'
            : 'No activity entries match your current filter.'}
        </div>
      ) : (
        <ul
          data-testid="admin-audit-log-list"
          className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden max-h-[420px] overflow-y-auto"
        >
          {filtered.map((entry) => {
            const tone = getActionTone(entry.action);
            const Icon = tone.Icon;
            const roleLabel =
              entry.actorRole === 'university_admin'
                ? 'University Admin'
                : entry.actorRole === 'department_admin'
                  ? 'Department Admin'
                  : entry.actorRole === 'admin'
                    ? 'Main Admin'
                    : STAFF_ROLE_DEFINITIONS[entry.actorRole]?.label || entry.actorRole;
            return (
              <li
                key={entry.id}
                data-testid={`audit-log-item-${entry.action}`}
                className="px-3.5 sm:px-4 py-3 bg-white hover:bg-slate-50/70 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span
                      className={`mt-0.5 w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${tone.bg} ${tone.text} ${tone.border}`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-xs font-bold text-slate-900">
                          {entry.actorName}
                        </span>
                        <span className="text-[11px] font-mono-tabular text-slate-500">
                          @{entry.actorUsername}
                        </span>
                        <span
                          className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-md border ${tone.bg} ${tone.text} ${tone.border}`}
                        >
                          {getAuditActionLabel(entry.action)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 mt-0.5 leading-snug">
                        {entry.summary}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {roleLabel} · {entry.portal}
                      </p>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1 text-[11px] font-mono-tabular text-slate-500 shrink-0">
                    <Clock className="w-3 h-3 text-slate-400" />
                    {formatLogTimestamp(entry.timestamp)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

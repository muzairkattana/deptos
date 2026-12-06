import React, { useState } from 'react';
import {
  Award,
  CalendarDays,
  CheckCircle2,
  Clock,
  CloudOff,
  Download,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AttendanceSessionDef,
  DeptForm,
  MultiSessionAttendanceConfig,
} from '../types';
import {
  clampThresholdPct,
  createDefaultSession,
  createMultiDayTemplateSessions,
  formatSessionWindow,
  type MultiSessionStats,
} from '../utils/attendanceSessions';
import type { QueuedCheckInItem } from '../utils/offlineCheckInQueue';

interface MultiSessionAttendancePanelProps {
  form: DeptForm;
  config: MultiSessionAttendanceConfig;
  activeSessionId: string | null;
  multiStats: MultiSessionStats;
  restrictedMode: boolean;
  onSelectSession: (sessionId: string | null) => void;
  onSaveConfig?: (nextConfig: MultiSessionAttendanceConfig) => void;
  onExportMultiSessionCsv?: () => void;
  // Offline Gate Queue props
  isOnline: boolean;
  forceOfflineMode: boolean;
  onToggleForceOfflineMode: (next: boolean) => void;
  offlineQueue: QueuedCheckInItem[];
  isFlushingQueue: boolean;
  onFlushOfflineQueue: () => void;
}

export const MultiSessionAttendancePanel: React.FC<MultiSessionAttendancePanelProps> = ({
  form,
  config,
  activeSessionId,
  multiStats,
  restrictedMode,
  onSelectSession,
  onSaveConfig,
  onExportMultiSessionCsv,
  isOnline,
  forceOfflineMode,
  onToggleForceOfflineMode,
  offlineQueue,
  isFlushingQueue,
  onFlushOfflineQueue,
}) => {
  const [editorOpen, setEditorOpen] = useState(false);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);

  // Local editor draft state
  const [draftEnabled, setDraftEnabled] = useState(config.enabled);
  const [draftThreshold, setDraftThreshold] = useState(config.eligibilityThresholdPct);
  const [draftEnforceCert, setDraftEnforceCert] = useState(config.enforceThresholdForCertificate);
  const [draftSessions, setDraftSessions] = useState<AttendanceSessionDef[]>(config.sessions);
  const [quickDays, setQuickDays] = useState(2);
  const [quickSlots, setQuickSlots] = useState<1 | 2>(2);
  const [quickStartDate, setQuickStartDate] = useState(
    form.deadline && /^\d{4}-\d{2}-\d{2}$/.test(form.deadline)
      ? form.deadline
      : new Date().toISOString().slice(0, 10)
  );

  const openEditor = () => {
    setDraftEnabled(config.enabled || true);
    setDraftThreshold(config.eligibilityThresholdPct);
    setDraftEnforceCert(config.enforceThresholdForCertificate);
    setDraftSessions(
      config.sessions.length > 0
        ? config.sessions
        : createMultiDayTemplateSessions({
            days: 2,
            slotsPerDay: 2,
            startDate: quickStartDate,
            venue: form.venue,
          })
    );
    setEditorOpen(true);
  };

  const handleApplyQuickTemplate = (days: number, slotsPerDay: 1 | 2) => {
    const generated = createMultiDayTemplateSessions({
      days,
      slotsPerDay,
      startDate: quickStartDate,
      venue: form.venue,
    });
    if (editorOpen) {
      setDraftEnabled(true);
      setDraftSessions(generated);
    } else if (onSaveConfig) {
      onSaveConfig({
        enabled: true,
        eligibilityThresholdPct: config.eligibilityThresholdPct || 75,
        enforceThresholdForCertificate: true,
        sessions: generated,
      });
      onSelectSession(generated[0]?.id || null);
    }
  };

  const handleSaveDraft = () => {
    if (!onSaveConfig) return;
    const cleaned = draftSessions
      .map((s, idx) => ({
        ...s,
        label: s.label.trim() || `Day ${idx + 1} · Session`,
        date: s.date.trim() || quickStartDate,
        startTime: s.startTime.trim() || '09:00',
        endTime: s.endTime.trim() || '12:00',
      }))
      .filter((s) => Boolean(s.id));

    const nextConfig: MultiSessionAttendanceConfig = {
      enabled: draftEnabled && cleaned.length > 0,
      eligibilityThresholdPct: clampThresholdPct(draftThreshold),
      enforceThresholdForCertificate: draftEnforceCert,
      sessions: cleaned,
    };
    onSaveConfig(nextConfig);
    if (nextConfig.enabled) {
      const stillValid = cleaned.some((s) => s.id === activeSessionId);
      onSelectSession(stillValid ? activeSessionId : cleaned[0]?.id || null);
    } else {
      onSelectSession(null);
    }
    setEditorOpen(false);
  };

  const effectivelyOffline = !isOnline || forceOfflineMode;
  const formQueuedCount = offlineQueue.filter((q) => q.formId === form.id).length;

  return (
    <div className="space-y-3">
      {/* Offline-First Gate Check-In Queue Bar */}
      <section
        data-testid="offline-checkin-bar"
        aria-label="Offline-first gate check-in sync status"
        className={`rounded-2xl border px-4 py-3 transition-colors ${
          effectivelyOffline
            ? 'bg-amber-50/90 border-amber-300'
            : offlineQueue.length > 0
              ? 'bg-sky-50/80 border-sky-200'
              : 'bg-white border-slate-200/90'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            {effectivelyOffline ? (
              <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
            ) : offlineQueue.length > 0 ? (
              <CloudOff className="w-4 h-4 text-sky-700 shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <Wifi className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  {!isOnline
                    ? 'Offline Gate Mode Active (No Wi-Fi)'
                    : forceOfflineMode
                      ? 'Offline Gate Mode Enabled (Local Queue)'
                      : offlineQueue.length > 0
                        ? `${offlineQueue.length} Queued Check-${offlineQueue.length === 1 ? 'In' : 'Ins'} Ready to Sync`
                        : 'Live Gate Sync Active'}
                </span>
                {offlineQueue.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-mono-tabular text-amber-800">
                      {offlineQueue.length} queued locally
                      {formQueuedCount > 0 && formQueuedCount !== offlineQueue.length
                        ? ` (${formQueuedCount} this form)`
                        : ''}
                    </span>
                  </>
                )}
              </p>
              <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                {effectivelyOffline
                  ? 'QR & manual check-ins are saved safely on this device with exact timestamps and will sync automatically when Wi-Fi reconnects.'
                  : offlineQueue.length > 0
                    ? 'Internet is available. Sync queued check-ins now to update cloud records and student portals.'
                    : 'Weak auditorium Wi-Fi? Switch to Offline Gate Mode so scans stay instant and sync in one batch later.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {offlineQueue.length > 0 && (
              <>
                <button
                  type="button"
                  data-testid="toggle-offline-queue-list-btn"
                  onClick={() => setQueueDrawerOpen((v) => !v)}
                  className="min-h-[34px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                >
                  {queueDrawerOpen ? 'Hide Queue' : `View Queue (${offlineQueue.length})`}
                </button>
                <button
                  type="button"
                  data-testid="sync-offline-queue-btn"
                  disabled={!isOnline || forceOfflineMode || isFlushingQueue}
                  onClick={onFlushOfflineQueue}
                  className="min-h-[34px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isFlushingQueue ? 'animate-spin' : ''}`} />
                  {isFlushingQueue ? 'Syncing…' : `Sync ${offlineQueue.length} Now`}
                </button>
              </>
            )}

            <button
              type="button"
              data-testid="toggle-offline-gate-mode-btn"
              onClick={() => onToggleForceOfflineMode(!forceOfflineMode)}
              className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                forceOfflineMode
                  ? 'bg-amber-700 border-amber-800 text-white hover:bg-amber-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {forceOfflineMode ? (
                <>
                  <Wifi className="w-3.5 h-3.5 shrink-0" />
                  Go Back Online
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  Offline Gate Mode
                </>
              )}
            </button>
          </div>
        </div>

        {/* Expandable Pending Queue Preview */}
        {queueDrawerOpen && offlineQueue.length > 0 && (
          <div className="mt-3 pt-3 border-t border-slate-200/80 space-y-1.5 max-h-44 overflow-y-auto">
            {offlineQueue.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 text-xs bg-white/90 rounded-lg border border-slate-200/80 px-3 py-1.5"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-slate-900">{item.participantName}</span>
                  {item.regNo && (
                    <span className="text-slate-500 font-mono-tabular ml-1.5">{item.regNo}</span>
                  )}
                  <span className="text-slate-500 ml-1.5">
                    · {item.status} ({item.method === 'qr' ? 'QR' : 'Manual'})
                  </span>
                </div>
                <span className="text-[11px] font-mono-tabular text-slate-500 whitespace-nowrap shrink-0">
                  {new Date(item.checkedInAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Multi-Day / Multi-Session Attendance & Eligibility Threshold Panel */}
      <section
        data-testid="multi-session-attendance-panel"
        aria-label="Multi-day and multi-session attendance"
        className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-5 shadow-2xs space-y-3.5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-bold text-slate-900 inline-flex items-center gap-1.5">
                <CalendarDays className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                Multi-Day &amp; Multi-Session Attendance
              </span>
              {config.enabled && (
                <>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="font-mono-tabular font-semibold text-emerald-700">
                    {config.sessions.length} Sessions
                  </span>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="font-mono-tabular font-semibold text-slate-700">
                    Certificate Eligibility ≥ {config.eligibilityThresholdPct}%
                  </span>
                </>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {config.enabled
                ? `Track attendance per day and time slot. ${multiStats.eligibleCount} of ${multiStats.totalParticipants} participants currently meet the ${config.eligibilityThresholdPct}% eligibility threshold.`
                : 'Enable multi-day & time-slot check-ins (e.g. Day 1 Morning/Afternoon, Day 2) with automatic certificate eligibility thresholds.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!config.enabled && !restrictedMode && onSaveConfig && (
              <>
                <button
                  type="button"
                  data-testid="enable-2day-sessions-btn"
                  onClick={() => handleApplyQuickTemplate(2, 2)}
                  className="min-h-[36px] px-3 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:bg-[var(--brand-primary)] hover:text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  + 2-Day (AM/PM)
                </button>
                <button
                  type="button"
                  data-testid="enable-3day-sessions-btn"
                  onClick={() => handleApplyQuickTemplate(3, 1)}
                  className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  + 3-Day Schedule
                </button>
              </>
            )}

            {config.enabled && onExportMultiSessionCsv && (
              <button
                type="button"
                data-testid="export-multisession-csv-btn"
                onClick={onExportMultiSessionCsv}
                className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                Multi-Day CSV
              </button>
            )}

            {!restrictedMode && onSaveConfig && (
              <button
                type="button"
                data-testid="manage-sessions-btn"
                onClick={openEditor}
                className="min-h-[36px] px-3.5 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)] text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Settings2 className="w-3.5 h-3.5 shrink-0" />
                {config.enabled ? 'Edit Schedule & Threshold' : 'Custom Schedule'}
              </button>
            )}
          </div>
        </div>

        {/* Active Session Selector Tabs + Eligibility Summary Strip */}
        {config.enabled && config.sessions.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
              {multiStats.sessionStats.map(({ session, present, rate }) => {
                const isSelected = activeSessionId === session.id;
                return (
                  <button
                    key={session.id}
                    type="button"
                    data-testid={`session-tab-${session.id}`}
                    onClick={() => onSelectSession(session.id)}
                    className={`text-left rounded-xl border px-3.5 py-2.5 transition-all ${
                      isSelected
                        ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-primary)] ring-1 ring-[var(--brand-primary)]/20'
                        : 'bg-slate-50/60 border-slate-200 hover:bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-bold truncate ${
                          isSelected ? 'text-[var(--brand-text-on-soft)]' : 'text-slate-900'
                        }`}
                      >
                        {session.label}
                      </span>
                      <span className="text-[11px] font-mono-tabular font-bold text-emerald-700 shrink-0">
                        {present}/{multiStats.totalParticipants}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 truncate">
                        <Clock className="w-3 h-3 shrink-0" />
                        {formatSessionWindow(session)}
                      </span>
                      <span className="font-mono-tabular text-slate-600 shrink-0">{rate}%</span>
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50/80 rounded-xl px-3.5 py-2 border border-slate-200/70">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <Award className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-mono-tabular">{multiStats.eligibleCount}</span> Eligible (≥{config.eligibilityThresholdPct}%)
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  <strong className="font-mono-tabular text-amber-700">{multiStats.belowThresholdCount}</strong> Below Threshold
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  Avg Attendance: <strong className="font-mono-tabular text-slate-900">{multiStats.averageAttendancePct}%</strong>
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                {config.enforceThresholdForCertificate
                  ? 'Certificate download locked until threshold met'
                  : 'Threshold tracked for reporting only'}
              </span>
            </div>
          </div>
        )}

        {/* Schedule & Threshold Configuration Drawer */}
        {editorOpen && !restrictedMode && (
          <div
            data-testid="multi-session-editor"
            className="mt-2 rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Configure Multi-Day Sessions &amp; Certificate Threshold
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Close session editor"
                className="w-8 h-8 rounded-lg hover:bg-slate-200/70 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Generator & Eligibility Controls */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-white rounded-xl border border-slate-200 p-3.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Quick Schedule Generator
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={quickStartDate}
                    onChange={(e) => setQuickStartDate(e.target.value)}
                    className="min-w-0 flex-1 min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs"
                  />
                  <select
                    aria-label="Days count"
                    value={quickDays}
                    onChange={(e) => setQuickDays(Number(e.target.value))}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs bg-white"
                  >
                    {[1, 2, 3, 4, 5, 7].map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 1 ? 'Day' : 'Days'}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Slots per day"
                    value={quickSlots}
                    onChange={(e) => setQuickSlots(Number(e.target.value) as 1 | 2)}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs bg-white"
                  >
                    <option value={1}>1/day</option>
                    <option value={2}>AM+PM</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => handleApplyQuickTemplate(quickDays, quickSlots)}
                  className="mt-2 w-full min-h-[32px] rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition-colors"
                >
                  Generate {quickDays * quickSlots} Sessions
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Certificate Eligibility Threshold (%)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={draftThreshold}
                    onChange={(e) => setDraftThreshold(Number(e.target.value))}
                    className="flex-1 accent-[var(--brand-primary)]"
                  />
                  <span className="font-mono-tabular text-sm font-bold text-slate-900 w-11 text-right">
                    {draftThreshold}%
                  </span>
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftEnforceCert}
                    onChange={(e) => setDraftEnforceCert(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Require threshold for certificate claim
                </label>
              </div>

              <div className="flex flex-col justify-between">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftEnabled}
                    onChange={(e) => setDraftEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Enable Multi-Session Mode
                </label>
                <p className="text-[11px] text-slate-500 mt-1">
                  Disabling returns to single-pass check-in while keeping saved session history intact.
                </p>
              </div>
            </div>

            {/* Individual Session Rows */}
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {draftSessions.map((sess, idx) => (
                <div
                  key={sess.id}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white rounded-xl border border-slate-200 p-2.5"
                >
                  <input
                    type="text"
                    value={sess.label}
                    onChange={(e) =>
                      setDraftSessions((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                      )
                    }
                    placeholder="Day 1 · Morning"
                    className="sm:col-span-4 min-h-[34px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium"
                  />
                  <input
                    type="date"
                    value={sess.date}
                    onChange={(e) =>
                      setDraftSessions((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, date: e.target.value } : item))
                      )
                    }
                    className="sm:col-span-3 min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs font-mono-tabular"
                  />
                  <div className="sm:col-span-4 flex items-center gap-1.5">
                    <input
                      type="time"
                      value={sess.startTime}
                      onChange={(e) =>
                        setDraftSessions((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, startTime: e.target.value } : item
                          )
                        )
                      }
                      className="flex-1 min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs font-mono-tabular"
                    />
                    <span className="text-xs text-slate-400">–</span>
                    <input
                      type="time"
                      value={sess.endTime}
                      onChange={(e) =>
                        setDraftSessions((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, endTime: e.target.value } : item
                          )
                        )
                      }
                      className="flex-1 min-h-[34px] px-2 rounded-lg border border-slate-200 text-xs font-mono-tabular"
                    />
                  </div>
                  <div className="sm:col-span-1 flex justify-end">
                    <button
                      type="button"
                      onClick={() =>
                        setDraftSessions((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label={`Remove ${sess.label}`}
                      className="w-8 h-8 rounded-lg text-rose-600 hover:bg-rose-50 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() =>
                  setDraftSessions((prev) => [
                    ...prev,
                    createDefaultSession(prev.length, quickStartDate, form.venue),
                  ])
                }
                className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Time Slot
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="min-h-[36px] px-3.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="save-sessions-config-btn"
                  onClick={handleSaveDraft}
                  className="min-h-[36px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Save Schedule
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

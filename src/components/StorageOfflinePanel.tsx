import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  clearSafeTemporaryCaches,
  formatStorageBytes,
  inspectLocalStorageBuckets,
  type StorageUsageSnapshot,
} from '../utils/storageManager';
import {
  computeOfflineReadiness,
  loadOfflineQueryQueue,
  readLastOfflineBackup,
} from '../utils/offlineSyncEngine';
import {
  readOfflineCheckInQueue as loadOfflineCheckInQueue,
  saveOfflineCheckInQueue,
} from '../utils/offlineCheckInQueue';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { ConfirmDialog } from './ConfirmDialog';

interface StorageOfflinePanelProps {
  activityLogsCount: number;
  emailThreadsCount: number;
  sentEmailCount: number;
  resolvedQueryCount: number;
  formsCount: number;
  recordsCount: number;
  onClearActivityLogs?: () => void;
  onClearEmailThreads?: (scope: 'sent' | 'resolved' | 'all') => Promise<number | void> | number | void;
  onSaveOfflineSnapshotNow: () => Promise<void>;
  onSyncOfflineQueuesNow: () => Promise<void>;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

type ClearActionId =
  | 'activity_logs'
  | 'sent_emails'
  | 'resolved_queries'
  | 'all_emails'
  | 'temp_caches'
  | 'offline_queue'
  | 'sw_cache';

export const StorageOfflinePanel: React.FC<StorageOfflinePanelProps> = ({
  activityLogsCount,
  emailThreadsCount,
  sentEmailCount,
  resolvedQueryCount,
  formsCount,
  recordsCount,
  onClearActivityLogs,
  onClearEmailThreads,
  onSaveOfflineSnapshotNow,
  onSyncOfflineQueuesNow,
  onToast,
}) => {
  const isOnline = useOnlineStatus();
  const { swRegistered } = usePWAInstall();
  const [snapshot, setSnapshot] = useState<StorageUsageSnapshot>(() =>
    inspectLocalStorageBuckets({
      emailThreadsCount,
      activityLogsCount,
      offlineQueueCount: loadOfflineCheckInQueue().length + loadOfflineQueryQueue().length,
    })
  );
  const [browserEstimate, setBrowserEstimate] = useState<{
    usage: number | null;
    quota: number | null;
  }>({ usage: null, quota: null });
  const [lastBackupIso, setLastBackupIso] = useState<string | null>(() => readLastOfflineBackup());
  const [savingOffline, setSavingOffline] = useState(false);
  const [syncingQueues, setSyncingQueues] = useState(false);
  const [pendingClear, setPendingClear] = useState<ClearActionId | null>(null);

  const refreshMetrics = useCallback(() => {
    const checkInCount = loadOfflineCheckInQueue().length;
    const queryQueueCount = loadOfflineQueryQueue().length;
    setSnapshot(
      inspectLocalStorageBuckets({
        emailThreadsCount,
        activityLogsCount,
        offlineQueueCount: checkInCount + queryQueueCount,
      })
    );
    setLastBackupIso(readLastOfflineBackup());
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
      navigator.storage
        .estimate()
        .then((est) => {
          setBrowserEstimate({
            usage: typeof est.usage === 'number' ? est.usage : null,
            quota: typeof est.quota === 'number' ? est.quota : null,
          });
        })
        .catch(() => {});
    }
  }, [activityLogsCount, emailThreadsCount]);

  useEffect(() => {
    refreshMetrics();
  }, [refreshMetrics]);

  const pendingCheckIns = loadOfflineCheckInQueue().length;
  const pendingQueries = loadOfflineQueryQueue().length;
  const readiness = computeOfflineReadiness({
    isOnline,
    pendingCheckIns,
    pendingQueries,
    lastOfflineBackupAt: lastBackupIso,
  });

  const handleSaveOfflineNow = async () => {
    setSavingOffline(true);
    try {
      await onSaveOfflineSnapshotNow();
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        reg?.active?.postMessage({ type: 'PRECACHE_NOW' });
      }
      refreshMetrics();
    } finally {
      setSavingOffline(false);
    }
  };

  const handleSyncQueuesNow = async () => {
    setSyncingQueues(true);
    try {
      await onSyncOfflineQueuesNow();
      refreshMetrics();
    } finally {
      setSyncingQueues(false);
    }
  };

  const executeConfirmedClear = async (action: ClearActionId) => {
    setPendingClear(null);
    if (action === 'activity_logs') {
      onClearActivityLogs?.();
    } else if (action === 'sent_emails') {
      const removed = await onClearEmailThreads?.('sent');
      onToast(
        `Cleared ${typeof removed === 'number' ? removed : sentEmailCount} sent email log${removed === 1 ? '' : 's'}.`,
        'success'
      );
    } else if (action === 'resolved_queries') {
      const removed = await onClearEmailThreads?.('resolved');
      onToast(
        `Cleared ${typeof removed === 'number' ? removed : resolvedQueryCount} resolved student quer${removed === 1 ? 'y' : 'ies'}.`,
        'success'
      );
    } else if (action === 'all_emails') {
      const removed = await onClearEmailThreads?.('all');
      onToast(
        `Cleared ${typeof removed === 'number' ? removed : emailThreadsCount} email & query inbox log${removed === 1 ? '' : 's'}.`,
        'success'
      );
    } else if (action === 'temp_caches') {
      const removedKeys = clearSafeTemporaryCaches();
      onToast(
        removedKeys > 0
          ? `Cleared ${removedKeys} temporary cache entr${removedKeys === 1 ? 'y' : 'ies'}.`
          : 'Temporary caches are already clean.',
        'info'
      );
    } else if (action === 'offline_queue') {
      saveOfflineCheckInQueue([]);
      onToast('Cleared pending offline check-in queue.', 'info');
    } else if (action === 'sw_cache') {
      try {
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          reg?.active?.postMessage({ type: 'PRECACHE_NOW' });
        }
        onToast('Offline app cache reset and refreshed cleanly.', 'success');
      } catch {
        onToast('Could not reset browser cache storage.', 'warning');
      }
    }
    window.setTimeout(refreshMetrics, 120);
  };

  const confirmDialogConfig: Record<
    ClearActionId,
    { title: string; description: string; confirmLabel: string }
  > = {
    activity_logs: {
      title: 'Clear Activity & Device Audit Logs?',
      description:
        'This clears portal audit logs locally and in cloud history to free storage. Your forms, student records, and active staff accounts stay untouched.',
      confirmLabel: 'Clear Activity Logs',
    },
    sent_emails: {
      title: 'Clear Sent Email Broadcast Logs?',
      description:
        'This deletes outbound broadcast history logs while keeping all incoming student queries intact.',
      confirmLabel: 'Clear Sent Logs',
    },
    resolved_queries: {
      title: 'Clear Resolved Student Queries?',
      description:
        'This removes queries already marked as Resolved while preserving all open/unanswered student queries.',
      confirmLabel: 'Clear Resolved Queries',
    },
    all_emails: {
      title: 'Clear All Email & Query Inbox Logs?',
      description:
        'This removes every saved email log and student query thread from local storage and cloud inbox.',
      confirmLabel: 'Clear Entire Inbox',
    },
    temp_caches: {
      title: 'Clear Temporary Caches & Search History?',
      description:
        'Removes cached short links, recent search history, and notification read history. All workspace records remain intact.',
      confirmLabel: 'Clear Caches',
    },
    offline_queue: {
      title: 'Clear Pending Offline Check-In Queue?',
      description:
        'Only clear this if the queued offline check-ins are no longer needed. Unsynced check-ins will be discarded.',
      confirmLabel: 'Clear Offline Queue',
    },
    sw_cache: {
      title: 'Refresh Offline App Shell Cache?',
      description:
        'Clears cached app files and immediately re-downloads a fresh offline copy for this device.',
      confirmLabel: 'Refresh App Cache',
    },
  };

  const usagePct =
    browserEstimate.usage && browserEstimate.quota && browserEstimate.quota > 0
      ? Math.min(100, Math.max(1, Math.round((browserEstimate.usage / browserEstimate.quota) * 100)))
      : null;

  return (
    <section
      data-testid="settings-storage-offline-panel"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] flex items-center justify-center shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Offline Storage, Logs &amp; Cache Management
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Keep full portal data cached on this device for offline access and safely clear old logs or email history
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={refreshMetrics}
          className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Recalculate
        </button>
      </div>

      {/* Offline-First Readiness Status Card */}
      <div className="rounded-2xl border border-slate-200/90 bg-slate-50/70 p-4 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isOnline ? (
              <span className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                <Wifi className="w-4 h-4" />
              </span>
            ) : (
              <span className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
                <WifiOff className="w-4 h-4" />
              </span>
            )}
            <div>
              <p className="text-xs font-bold text-slate-900">{readiness.statusLabel}</p>
              <p className="text-[11px] text-slate-600">
                {formsCount} form{formsCount === 1 ? '' : 's'} &amp; {recordsCount} record
                {recordsCount === 1 ? '' : 's'} stored locally in IndexedDB
                {lastBackupIso
                  ? ` · Last offline save ${new Date(lastBackupIso).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="save-offline-snapshot-btn"
              disabled={savingOffline}
              onClick={() => void handleSaveOfflineNow()}
              className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Database className={`w-3.5 h-3.5 ${savingOffline ? 'animate-pulse' : ''}`} />
              {savingOffline ? 'Caching…' : 'Save Offline Copy Now'}
            </button>
            {readiness.totalPending > 0 && isOnline && (
              <button
                type="button"
                data-testid="sync-offline-queues-btn"
                disabled={syncingQueues}
                onClick={() => void handleSyncQueuesNow()}
                className="min-h-[38px] px-3.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <CloudUpload className={`w-3.5 h-3.5 ${syncingQueues ? 'animate-bounce' : ''}`} />
                Sync {readiness.totalPending} Pending
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-semibold text-slate-700">IndexedDB Mirror</span>
          </div>
          <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-semibold text-slate-700">Firestore Offline Cache</span>
          </div>
          <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center gap-1.5">
            <CheckCircle2
              className={`w-3.5 h-3.5 shrink-0 ${
                swRegistered ? 'text-emerald-600' : 'text-amber-500'
              }`}
            />
            <span className="font-semibold text-slate-700">
              {swRegistered ? 'App Shell Cached' : 'Offline Shell Ready'}
            </span>
          </div>
          <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
            <span className="font-semibold text-slate-700">Auto-Sync Online</span>
          </div>
        </div>

        {browserEstimate.usage !== null && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between text-[11px] text-slate-600">
              <span className="font-semibold">Device Storage Used</span>
              <span className="font-mono-tabular">
                {formatStorageBytes(browserEstimate.usage)}
                {browserEstimate.quota
                  ? ` / ${formatStorageBytes(browserEstimate.quota)}`
                  : ''}
                {' · '}Local keys: {formatStorageBytes(snapshot.totalLocalBytes)}
              </span>
            </div>
            {usagePct !== null && (
              <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--brand-primary)]"
                  style={{ width: `${usagePct}%` }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Categorized Cleanup Actions */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Clear Logs, Email Inbox &amp; Caches
          </h3>
          <span className="text-[11px] text-emerald-700 font-medium">
            Forms &amp; student records are never deleted here
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Activity & Device Audit Logs */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Activity &amp; Device Audit Logs</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {activityLogsCount} log entr{activityLogsCount === 1 ? 'y' : 'ies'} ·{' '}
                {formatStorageBytes(
                  snapshot.buckets.find((b) => b.id === 'activity_logs')?.bytes || 0
                )}
              </p>
            </div>
            <button
              type="button"
              data-testid="storage-clear-activity-logs-btn"
              disabled={!onClearActivityLogs || activityLogsCount === 0}
              onClick={() => setPendingClear('activity_logs')}
              className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 disabled:opacity-45 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Logs
            </button>
          </div>

          {/* Sent Email Broadcast History */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Sent Email Broadcast Logs</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {sentEmailCount} sent broadcast{sentEmailCount === 1 ? '' : 's'} (keeps student queries)
              </p>
            </div>
            <button
              type="button"
              data-testid="storage-clear-sent-emails-btn"
              disabled={!onClearEmailThreads || sentEmailCount === 0}
              onClick={() => setPendingClear('sent_emails')}
              className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 disabled:opacity-45 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Sent
            </button>
          </div>

          {/* Resolved Student Queries */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Resolved Student Queries</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {resolvedQueryCount} resolved quer{resolvedQueryCount === 1 ? 'y' : 'ies'} (keeps open ones)
              </p>
            </div>
            <button
              type="button"
              data-testid="storage-clear-resolved-queries-btn"
              disabled={!onClearEmailThreads || resolvedQueryCount === 0}
              onClick={() => setPendingClear('resolved_queries')}
              className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 disabled:opacity-45 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Resolved
            </button>
          </div>

          {/* All Email & Query Inbox Logs */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Entire Email &amp; Query Inbox</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {emailThreadsCount} total thread{emailThreadsCount === 1 ? '' : 's'} ·{' '}
                {formatStorageBytes(
                  snapshot.buckets.find((b) => b.id === 'email_inbox')?.bytes || 0
                )}
              </p>
            </div>
            <button
              type="button"
              data-testid="storage-clear-all-emails-btn"
              disabled={!onClearEmailThreads || emailThreadsCount === 0}
              onClick={() => setPendingClear('all_emails')}
              className="min-h-[36px] px-3 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-45 text-rose-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear All
            </button>
          </div>

          {/* Temporary Caches */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Temporary Caches &amp; History</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Short links, search history &amp; notification state ·{' '}
                {formatStorageBytes(
                  snapshot.buckets.find((b) => b.id === 'cert_cache')?.bytes || 0
                )}
              </p>
            </div>
            <button
              type="button"
              data-testid="storage-clear-temp-caches-btn"
              onClick={() => setPendingClear('temp_caches')}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5 text-slate-500" />
              Clear Cache
            </button>
          </div>

          {/* Offline App Cache & Queue */}
          <div className="rounded-xl border border-slate-200 p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">Offline App Shell &amp; Queue</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {pendingCheckIns} check-in{pendingCheckIns === 1 ? '' : 's'} queued · Refresh SW cache
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {pendingCheckIns > 0 && (
                <button
                  type="button"
                  onClick={() => setPendingClear('offline_queue')}
                  className="min-h-[36px] px-2.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold"
                >
                  Clear Queue
                </button>
              )}
              <button
                type="button"
                data-testid="storage-refresh-sw-cache-btn"
                onClick={() => setPendingClear('sw_cache')}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                Refresh
              </button>
            </div>
          </div>
        </div>
      </div>

      {pendingClear && (
        <ConfirmDialog
          open
          title={confirmDialogConfig[pendingClear].title}
          description={confirmDialogConfig[pendingClear].description}
          confirmLabel={confirmDialogConfig[pendingClear].confirmLabel}
          destructive={pendingClear !== 'sw_cache'}
          onConfirm={() => void executeConfirmedClear(pendingClear)}
          onCancel={() => setPendingClear(null)}
        />
      )}
    </section>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  ClipboardList,
  FileText,
  Inbox,
  Mail,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  WorkspaceNotificationCategory,
  WorkspaceNotificationItem,
} from '../utils/notificationEngine';

interface NotificationCenterProps {
  notifications: WorkspaceNotificationItem[];
  onSelectNotification: (item: WorkspaceNotificationItem) => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onOpenQueriesInbox: () => void;
  browserAlertsEnabled: boolean;
  onToggleBrowserAlerts: () => void;
}

function formatRelativeTimestamp(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'Just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

const CATEGORY_ICON: Record<
  WorkspaceNotificationCategory,
  React.ComponentType<{ className?: string }>
> = {
  query: Inbox,
  submission: ClipboardList,
  email: Mail,
  attendance: UserCheck,
  form: FileText,
};

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  notifications,
  onSelectNotification,
  onMarkRead,
  onMarkAllRead,
  onDismiss,
  onDismissAll,
  onOpenQueriesInbox,
  browserAlertsEnabled,
  onToggleBrowserAlerts,
}) => {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'queries'>('all');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );
  const urgentUnreadCount = useMemo(
    () => notifications.filter((n) => !n.read && n.severity === 'urgent').length,
    [notifications]
  );
  const queryCount = useMemo(
    () => notifications.filter((n) => n.category === 'query').length,
    [notifications]
  );

  const visibleItems = useMemo(() => {
    if (filter === 'unread') return notifications.filter((n) => !n.read);
    if (filter === 'queries') return notifications.filter((n) => n.category === 'query');
    return notifications;
  }, [filter, notifications]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const supportsBrowserNotif =
    typeof window !== 'undefined' && typeof window.Notification !== 'undefined';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="header-notifications-btn"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Open notifications'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-[var(--brand-border)] bg-white/95 hover:bg-white text-slate-700 shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-primary)]"
      >
        {urgentUnreadCount > 0 ? (
          <BellRing className="w-4 h-4 text-[var(--brand-primary)]" />
        ) : (
          <Bell className="w-4 h-4 text-slate-700" />
        )}
        {unreadCount > 0 && (
          <span
            data-testid="header-notifications-badge"
            className={`absolute -top-1.5 -right-1.5 min-w-[19px] h-[19px] px-1 rounded-full text-[10px] font-bold font-mono-tabular text-white flex items-center justify-center shadow-xs border-2 border-white ${
              urgentUnreadCount > 0 ? 'bg-rose-600' : 'bg-[var(--brand-primary)]'
            }`}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Workspace notifications"
          data-testid="notification-center-popover"
          className="fixed sm:absolute right-3 sm:right-0 left-3 sm:left-auto top-[64px] sm:top-[calc(100%+8px)] sm:w-[400px] max-h-[78vh] rounded-2xl bg-white border border-slate-200/95 shadow-xl z-50 flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/70">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span>Notifications</span>
                {unreadCount > 0 && (
                  <span className="text-[11px] font-mono-tabular font-semibold px-1.5 py-0.5 rounded-md bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)]">
                    {unreadCount} new
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-slate-500">
                Student queries, submissions, deadlines &amp; mail alerts
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {supportsBrowserNotif && (
                <button
                  type="button"
                  onClick={onToggleBrowserAlerts}
                  title={
                    browserAlertsEnabled
                      ? 'Device alert notifications enabled (click to pause)'
                      : 'Enable device notifications for new student queries'
                  }
                  aria-label={
                    browserAlertsEnabled
                      ? 'Pause device notifications'
                      : 'Enable device notifications'
                  }
                  className={`min-h-[30px] px-2 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 border transition-colors ${
                    browserAlertsEnabled
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {browserAlertsEnabled ? (
                    <BellRing className="w-3.5 h-3.5" />
                  ) : (
                    <BellOff className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {browserAlertsEnabled ? 'Alerts On' : 'Alerts'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Filter & Bulk Controls */}
          <div className="px-4 py-2 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-white">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100">
              {(
                [
                  { id: 'all', label: `All (${notifications.length})` },
                  { id: 'unread', label: `Unread (${unreadCount})` },
                  { id: 'queries', label: `Queries (${queryCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    filter === tab.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <button
                  type="button"
                  data-testid="notif-mark-all-read"
                  onClick={onMarkAllRead}
                  className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Read all
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  data-testid="notif-clear-all"
                  onClick={onDismissAll}
                  className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Notification Items List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {visibleItems.length === 0 ? (
              <div className="py-10 px-6 text-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center">
                  <Check className="w-5 h-5" />
                </div>
                <p className="text-xs font-bold text-slate-900">All Caught Up</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {filter === 'queries'
                    ? 'No unanswered student queries right now.'
                    : filter === 'unread'
                      ? 'You have no unread notifications.'
                      : 'Everything in your workspace is up to date.'}
                </p>
              </div>
            ) : (
              visibleItems.map((item) => {
                const Icon = CATEGORY_ICON[item.category] || Bell;
                const severityColor =
                  item.severity === 'urgent'
                    ? 'bg-rose-50 text-rose-700 border-rose-200/80'
                    : item.severity === 'warning'
                      ? 'bg-amber-50 text-amber-700 border-amber-200/80'
                      : 'bg-sky-50 text-sky-700 border-sky-200/80';

                return (
                  <div
                    key={item.id}
                    data-testid={`notif-item-${item.id}`}
                    className={`px-4 py-3 flex items-start gap-3 transition-colors ${
                      item.read ? 'bg-white' : 'bg-[var(--brand-soft-bg)]/35'
                    } hover:bg-slate-50`}
                  >
                    <div
                      className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${severityColor}`}
                    >
                      {item.severity === 'urgent' && item.category !== 'query' ? (
                        <AlertCircle className="w-4 h-4" />
                      ) : item.severity === 'warning' && item.category === 'email' ? (
                        <AlertTriangle className="w-4 h-4" />
                      ) : (
                        <Icon className="w-4 h-4" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => {
                          onMarkRead(item.id);
                          setOpen(false);
                          onSelectNotification(item);
                        }}
                        className="w-full text-left group"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p
                            className={`text-xs leading-snug ${
                              item.read ? 'font-semibold text-slate-700' : 'font-bold text-slate-950'
                            } group-hover:text-[var(--brand-primary)]`}
                          >
                            {item.title}
                          </p>
                          {!item.read && (
                            <span
                              aria-label="Unread"
                              className="w-2 h-2 rounded-full bg-[var(--brand-primary)] shrink-0 mt-1"
                            />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-4 break-words leading-relaxed">
                          {item.message}
                        </p>
                        <div className="mt-1.5 flex items-center gap-2 text-[10px]">
                          <span className="font-semibold text-[var(--brand-primary)] group-hover:underline">
                            {item.actionLabel} →
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-400 font-mono-tabular">
                            {formatRelativeTimestamp(item.createdAt)}
                          </span>
                        </div>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onDismiss(item.id)}
                      aria-label={`Dismiss notification: ${item.title}`}
                      title="Dismiss"
                      className="w-6 h-6 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 flex items-center justify-center shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer Quick Jump */}
          <div className="px-4 py-2.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenQueriesInbox();
              }}
              className="text-xs font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-1.5"
            >
              <Inbox className="w-3.5 h-3.5" />
              Open Student Queries Inbox
            </button>
            <span className="text-[10px] text-slate-400">Press Esc to close</span>
          </div>
        </div>
      )}
    </div>
  );
};

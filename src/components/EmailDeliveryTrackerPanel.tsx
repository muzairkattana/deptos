import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  fetchBrevoDeliveryEvents,
  type DeliveryEventsResponse,
} from '../services/brevoClient';
import type { DeliveryEventRecord } from '../utils/emailDeliverability';

type TrackerFilter = 'all' | 'delivered' | 'bounced' | 'blocked_spam' | 'deferred';

interface EmailDeliveryTrackerPanelProps {
  onLocateRecipientInComposer?: (email: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

function formatEventTimestamp(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19).replace('T', ' ');
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderStatusLabel(ev: DeliveryEventRecord) {
  if (ev.category === 'delivered') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        {ev.label}
      </span>
    );
  }
  if (ev.category === 'engagement') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 whitespace-nowrap">
        <Eye className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        {ev.label}
      </span>
    );
  }
  if (ev.category === 'deferred') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        {ev.label}
      </span>
    );
  }
  if (ev.category === 'bounced') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
        {ev.label}
      </span>
    );
  }
  if (ev.category === 'blocked_spam') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
        {ev.label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
      <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      {ev.label}
    </span>
  );
}

export const EmailDeliveryTrackerPanel: React.FC<EmailDeliveryTrackerPanelProps> = ({
  onLocateRecipientInComposer,
  onToast,
}) => {
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [filter, setFilter] = useState<TrackerFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<DeliveryEventsResponse | null>(null);

  const loadEvents = useCallback(async (targetDays: number) => {
    setLoading(true);
    const res = await fetchBrevoDeliveryEvents({ days: targetDays, limit: 200 });
    setData(res);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadEvents(days);
  }, [days, loadEvents]);

  const filteredEvents = useMemo(() => {
    const events = data?.events || [];
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (filter === 'delivered' && ev.category !== 'delivered' && ev.category !== 'engagement') {
        return false;
      }
      if (filter === 'bounced' && ev.category !== 'bounced') {
        return false;
      }
      if (filter === 'blocked_spam' && ev.category !== 'blocked_spam') {
        return false;
      }
      if (filter === 'deferred' && ev.category !== 'deferred') {
        return false;
      }
      if (q) {
        const hay = `${ev.email} ${ev.subject} ${ev.reason} ${ev.label} ${ev.from}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data?.events, filter, searchQuery]);

  const problemEmails = useMemo(() => {
    const set = new Set<string>();
    for (const ev of data?.events || []) {
      if ((ev.category === 'bounced' || ev.category === 'blocked_spam') && ev.email) {
        set.add(ev.email);
      }
    }
    return Array.from(set);
  }, [data?.events]);

  const handleCopyProblemEmails = async () => {
    if (problemEmails.length === 0) {
      onToast('No bounced or blocked recipient addresses found in this period.', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(problemEmails.join('\n'));
      onToast(`Copied ${problemEmails.length} bounced/blocked email address${problemEmails.length === 1 ? '' : 'es'}.`, 'success');
    } catch {
      onToast('Unable to access clipboard in this browser context.', 'warning');
    }
  };

  const summary = data?.summary || {
    total: 0,
    delivered: 0,
    opened: 0,
    deferred: 0,
    bounced: 0,
    blockedOrSpam: 0,
    uniqueRecipients: 0,
  };

  return (
    <section
      data-testid="email-delivery-tracker-panel"
      className="rounded-2xl bg-white border border-slate-200 p-5 space-y-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Live Delivery Status Tracker</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Inspect actual mail server outcomes—delivered, opened, deferred, bounced, blocked, or marked spam—across recent participant broadcasts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 gap-0.5">
            {([7, 14, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`tracker-days-${d}`}
                onClick={() => setDays(d)}
                className={`min-h-[32px] px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  days === d
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {d} Days
              </button>
            ))}
          </div>

          {problemEmails.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyProblemEmails()}
              className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy Failed ({problemEmails.length})
            </button>
          )}

          <button
            type="button"
            data-testid="tracker-refresh-btn"
            onClick={() => void loadEvents(days)}
            disabled={loading}
            className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Key Outcome Metrics Strip (single hairline strip, tabular numerals, zero pills) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 border border-slate-200 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200 bg-slate-50/50">
        <div className="px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Delivered</div>
          <div className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
            {summary.delivered}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Opened</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
            {summary.opened}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Deferred</div>
          <div className="text-lg font-bold text-amber-700 tabular-nums mt-0.5">
            {summary.deferred}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Bounced</div>
          <div className="text-lg font-bold text-rose-700 tabular-nums mt-0.5">
            {summary.bounced}
          </div>
        </div>
        <div className="px-4 py-3 col-span-2 sm:col-span-1">
          <div className="text-[11px] font-medium text-slate-500">Blocked / Spam</div>
          <div className="text-lg font-bold text-red-700 tabular-nums mt-0.5">
            {summary.blockedOrSpam}
          </div>
        </div>
      </div>

      {/* Unsupported / Error State */}
      {!loading && data && !data.supported && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Live event reporting unavailable in SMTP-only mode:</span>{' '}
            {data.message || 'Add BREVO_API_KEY in server environment variables to inspect live delivery, bounce, and spam outcomes.'}
          </div>
        </div>
      )}

      {!loading && data && data.error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-xs text-rose-900 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Could not load delivery tracker:</span> {data.error}
          </div>
        </div>
      )}

      {/* Filter Bar & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-1 gap-1">
          {(
            [
              { id: 'all', label: `All (${summary.total})` },
              { id: 'delivered', label: `Delivered (${summary.delivered + summary.opened})` },
              { id: 'bounced', label: `Bounced (${summary.bounced})` },
              { id: 'blocked_spam', label: `Blocked & Spam (${summary.blockedOrSpam})` },
              { id: 'deferred', label: `Deferred (${summary.deferred})` },
            ] as Array<{ id: TrackerFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`tracker-filter-${tab.id}`}
              onClick={() => setFilter(tab.id)}
              className={`min-h-[32px] px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                filter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by email, subject, reason..."
            className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900 bg-white"
          />
        </div>
      </div>

      {/* Event Table */}
      {loading ? (
        <div className="py-12 text-center text-xs text-slate-500 flex flex-col items-center justify-center gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
          Loading delivery outcomes for the past {days} days...
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="py-10 px-4 text-center border border-dashed border-slate-200 rounded-xl">
          <p className="text-xs font-semibold text-slate-700">
            No matching delivery events in the past {days} days.
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            {filter === 'all'
              ? 'Once you send participant broadcasts through the mail service, delivery confirmations, opens, bounces, and spam reports will appear here automatically.'
              : 'Try switching back to All events or expanding the time window to 30 days.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <th className="py-2.5 px-3.5 whitespace-nowrap">Time</th>
                <th className="py-2.5 px-3.5 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-3.5 whitespace-nowrap">Recipient</th>
                <th className="py-2.5 px-3.5">Subject &amp; Server Details</th>
                {onLocateRecipientInComposer && (
                  <th className="py-2.5 px-3.5 text-right whitespace-nowrap">Action</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredEvents.map((ev) => (
                <tr key={ev.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2.5 px-3.5 text-slate-500 tabular-nums whitespace-nowrap align-top">
                    {formatEventTimestamp(ev.date)}
                  </td>
                  <td className="py-2.5 px-3.5 align-top">{renderStatusLabel(ev)}</td>
                  <td className="py-2.5 px-3.5 align-top">
                    <div className="font-medium text-slate-900 break-all">{ev.email || '—'}</div>
                    {ev.from && (
                      <div className="text-[11px] text-slate-400 mt-0.5 truncate max-w-[200px]">
                        From: {ev.from}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3.5 align-top max-w-md">
                    <div className="text-slate-800 font-medium line-clamp-1">
                      {ev.subject || 'Transactional Message'}
                    </div>
                    {ev.reason && (
                      <div className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                        {ev.reason}
                      </div>
                    )}
                  </td>
                  {onLocateRecipientInComposer && (
                    <td className="py-2.5 px-3.5 text-right align-top whitespace-nowrap">
                      {(ev.category === 'bounced' || ev.category === 'deferred') && ev.email ? (
                        <button
                          type="button"
                          onClick={() => onLocateRecipientInComposer(ev.email)}
                          className="min-h-[28px] px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <Send className="w-3 h-3" />
                          Resend
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">—</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  Mail,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { CertificateRetryJob } from '../types';

interface CertificateRetryQueueBarProps {
  jobs: CertificateRetryJob[];
  retryingIds: Set<string>;
  retryingAll: boolean;
  onRetryJob: (jobId: string) => void;
  onRetryAll: () => void;
  onDismissJob: (jobId: string) => void;
  onClearAll?: () => void;
  compact?: boolean;
}

function formatRetryEta(nextAttemptAt: string, attempts: number, maxAttempts: number): string {
  if (attempts >= maxAttempts) return 'Max attempts reached';
  const diffMs = new Date(nextAttemptAt).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 5000) return 'Retrying soon';
  const mins = Math.ceil(diffMs / 60_000);
  if (mins <= 1) return 'Next retry <1m';
  return `Next retry in ${mins}m`;
}

export const CertificateRetryQueueBar: React.FC<CertificateRetryQueueBarProps> = ({
  jobs,
  retryingIds,
  retryingAll,
  onRetryJob,
  onRetryAll,
  onDismissJob,
  onClearAll,
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(false);

  if (!jobs.length) return null;

  const maxedOutCount = jobs.filter((j) => j.attempts >= j.maxAttempts).length;
  const queuedCount = jobs.length - maxedOutCount;

  return (
    <div
      data-testid="certificate-retry-queue-bar"
      className="rounded-2xl border border-amber-200 bg-amber-50/75 px-4 py-3 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
            <Mail className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-bold text-amber-950">
              Certificate Email Auto-Retry Queue
            </p>
            <p className="text-[11.5px] text-amber-900 font-mono-tabular">
              {queuedCount > 0 ? `${queuedCount} queued` : ''}
              {queuedCount > 0 && maxedOutCount > 0 ? ' · ' : ''}
              {maxedOutCount > 0 ? `${maxedOutCount} needs manual retry` : ''}
              {' · '}Auto-retries online
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="cert-retry-all-btn"
            disabled={retryingAll}
            onClick={onRetryAll}
            className="min-h-[38px] px-3.5 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-55 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retryingAll ? 'animate-spin' : ''}`} />
            {retryingAll ? 'Retrying…' : `Retry All (${jobs.length})`}
          </button>

          <button
            type="button"
            data-testid="cert-retry-toggle-details-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="min-h-[38px] px-3 rounded-xl border border-amber-300 bg-white hover:bg-amber-50 text-amber-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-colors"
          >
            {expanded ? (
              <>
                Hide Queue
                <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                View Queue
                <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div
          data-testid="certificate-retry-queue-list"
          className={`rounded-xl border border-amber-200/90 bg-white divide-y divide-slate-100 ${
            compact ? 'max-h-56 overflow-y-auto' : 'max-h-72 overflow-y-auto'
          }`}
        >
          {jobs.map((job) => {
            const busy = retryingAll || retryingIds.has(job.id);
            const triggerLabel =
              job.triggerSource === 'present'
                ? 'Present Check-In'
                : job.triggerSource === 'verified'
                  ? 'Verified Status'
                  : job.triggerSource === 'claim'
                    ? 'QR Claim'
                    : 'Manual Send';

            return (
              <div
                key={job.id}
                data-testid="certificate-retry-job-row"
                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-semibold text-slate-900 truncate">
                    {job.participantName}{' '}
                    <span className="font-normal text-slate-500">({job.recipientEmail})</span>
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{job.formTitle}</span>
                    <span>·</span>
                    <span>Trigger: {triggerLabel}</span>
                    <span>·</span>
                    <span>
                      Attempt {job.attempts}/{job.maxAttempts}
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                      <Clock className="w-3 h-3 shrink-0" />
                      {formatRetryEta(job.nextRetryAt, job.attempts, job.maxAttempts)}
                    </span>
                  </p>
                  {job.lastError && (
                    <p className="text-[11px] text-rose-700 inline-flex items-center gap-1 break-words">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{job.lastError}</span>
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRetryJob(job.id)}
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                    Retry
                  </button>
                  <button
                    type="button"
                    aria-label={`Dismiss retry job for ${job.participantName}`}
                    disabled={busy}
                    onClick={() => onDismissJob(job.id)}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 text-slate-500 text-[11px] font-semibold inline-flex items-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {onClearAll && jobs.length > 1 && (
            <div className="px-3.5 py-2 bg-slate-50 flex justify-end">
              <button
                type="button"
                onClick={onClearAll}
                className="text-[11px] font-semibold text-slate-500 hover:text-rose-700"
              >
                Dismiss All Queued Items
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
} from 'lucide-react';
import type { SmartOperationAction } from '../utils/smartOperations';

interface SmartActionCenterProps {
  actions: SmartOperationAction[];
  hasWorkspaceActivity: boolean;
  onExecuteAction: (action: SmartOperationAction) => void;
}

export const SmartActionCenter: React.FC<SmartActionCenterProps> = ({
  actions,
  hasWorkspaceActivity,
  onExecuteAction,
}) => {
  if (!hasWorkspaceActivity && actions.length === 0) {
    return null;
  }

  return (
    <section
      data-testid="smart-action-center"
      aria-label="Priority operations queue"
      className="rounded-2xl bg-white border border-slate-200/90 overflow-hidden"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 sm:px-6 py-4 border-b border-slate-100 bg-slate-50/40">
        <div className="min-w-0">
          <h2 className="font-display text-sm sm:text-base font-bold text-slate-900 tracking-tight">
            Smart Operations Queue
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live priorities detected from your active forms, submissions, seat limits, and check-ins.
          </p>
        </div>
        <p className="text-xs font-mono-tabular font-semibold text-slate-600 whitespace-nowrap shrink-0">
          {actions.length === 0
            ? 'All clear · 0 open actions'
            : `${actions.length} ${actions.length === 1 ? 'action' : 'actions'} ready`}
        </p>
      </div>

      {actions.length === 0 ? (
        <div className="px-4 sm:px-6 py-4 flex items-center gap-3 text-xs text-slate-600">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            No duplicate submissions, pending reviews, or imminent seat caps detected across this portal.
          </span>
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {actions.map((action) => {
            const isUrgent = action.severity === 'urgent';
            const isAttention = action.severity === 'attention';
            const StatusIcon = isUrgent
              ? AlertCircle
              : isAttention
                ? AlertTriangle
                : Info;
            const statusTextClass = isUrgent
              ? 'text-rose-700'
              : isAttention
                ? 'text-amber-700'
                : 'text-[var(--brand-text-on-soft)]';
            const statusLabel = isUrgent
              ? 'Urgent'
              : isAttention
                ? 'Needs Attention'
                : 'Ready';

            return (
              <div
                key={action.id}
                data-testid={`smart-action-${action.target}`}
                className="px-4 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <StatusIcon
                    className={`w-4 h-4 mt-0.5 shrink-0 ${statusTextClass}`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium">
                      <span className={`font-semibold ${statusTextClass}`}>{statusLabel}</span>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="text-slate-600">{action.category}</span>
                      <span aria-hidden="true" className="text-slate-400">·</span>
                      <span className="font-mono-tabular font-semibold text-slate-800">
                        {action.metricLabel}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 mt-0.5 leading-snug">
                      {action.title}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      {action.detail}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onExecuteAction(action)}
                  className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
                >
                  <span>{action.ctaLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

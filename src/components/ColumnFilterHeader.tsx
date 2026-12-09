import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Filter,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  getColumnSortLabels,
  isColumnFilterActive,
  type ColumnFilterKind,
  type ColumnFilterRule,
  type ColumnSortSpec,
} from '../utils/tableColumnFilterEngine';

interface ColumnFilterHeaderProps {
  columnId: string;
  label: string;
  kind: ColumnFilterKind;
  uniqueValues: string[];
  rule?: ColumnFilterRule;
  sort: ColumnSortSpec | null;
  onChangeRule: (columnId: string, nextRule: ColumnFilterRule | null) => void;
  onChangeSort: (nextSort: ColumnSortSpec | null) => void;
  align?: 'left' | 'right';
}

export const ColumnFilterHeader: React.FC<ColumnFilterHeaderProps> = ({
  columnId,
  label,
  kind,
  uniqueValues,
  rule,
  sort,
  onChangeRule,
  onChangeSort,
  align = 'left',
}) => {
  const [open, setOpen] = useState(false);
  const [optionSearch, setOptionSearch] = useState('');
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; maxHeight: number }>({
    top: 0,
    left: 0,
    maxHeight: 420,
  });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const isSorted = sort?.columnId === columnId;
  const sortDir = isSorted ? sort.direction : null;
  const isFiltered = isColumnFilterActive(rule);
  const sortLabels = useMemo(() => getColumnSortLabels(kind), [kind]);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const popWidth = 288; // w-72
      const margin = 12;
      let left = align === 'right' ? rect.right - popWidth : rect.left;
      left = Math.max(margin, Math.min(left, window.innerWidth - popWidth - margin));
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      let top = rect.bottom + 6;
      let maxHeight = Math.max(220, Math.min(440, spaceBelow));
      if (spaceBelow < 240 && spaceAbove > spaceBelow) {
        maxHeight = Math.max(220, Math.min(440, spaceAbove));
        top = Math.max(margin, rect.top - Math.min(340, maxHeight) - 6);
      }
      setPopoverPos({ top, left, maxHeight });
    };

    updatePosition();
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, align]);

  const filteredUniqueValues = useMemo(() => {
    const q = optionSearch.trim().toLowerCase();
    if (!q) return uniqueValues.slice(0, 60);
    return uniqueValues.filter((val) => val.toLowerCase().includes(q)).slice(0, 60);
  }, [uniqueValues, optionSearch]);

  const updateRule = (patch: Partial<ColumnFilterRule>) => {
    const next: ColumnFilterRule = { ...(rule || {}), ...patch };
    if (!isColumnFilterActive(next)) {
      onChangeRule(columnId, null);
    } else {
      onChangeRule(columnId, next);
    }
  };

  const toggleSelectedValue = (value: string) => {
    const current = rule?.selectedValues || [];
    const exists = current.includes(value);
    const nextSelected = exists ? current.filter((v) => v !== value) : [...current, value];
    updateRule({ selectedValues: nextSelected.length > 0 ? nextSelected : undefined });
  };

  const handleQuickSortClick = () => {
    if (!isSorted) {
      onChangeSort({ columnId, direction: 'asc', kind });
    } else if (sortDir === 'asc') {
      onChangeSort({ columnId, direction: 'desc', kind });
    } else {
      onChangeSort(null);
    }
  };

  const showNumericRange = kind === 'number' || kind === 'sequence';
  const showDateRange = kind === 'date' || kind === 'datetime';
  const showTimeRange = kind === 'time' || kind === 'datetime';
  const showMultiSelect = uniqueValues.length > 0 && kind !== 'sequence';

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1 max-w-full">
      <button
        type="button"
        onClick={handleQuickSortClick}
        title={`Sort by ${label}`}
        className={`inline-flex items-center gap-1 text-left font-semibold uppercase tracking-wider text-[11px] transition-colors truncate max-w-[170px] ${
          isSorted ? 'text-[var(--brand-primary)]' : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <span className="truncate">{label}</span>
        {sortDir === 'asc' ? (
          <ArrowUp className="w-3 h-3 shrink-0" />
        ) : sortDir === 'desc' ? (
          <ArrowDown className="w-3 h-3 shrink-0" />
        ) : (
          <ArrowUpDown className="w-3 h-3 shrink-0 opacity-40" />
        )}
      </button>

      <button
        type="button"
        data-testid={`col-filter-btn-${columnId}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={`Filter and sort ${label}`}
        aria-expanded={open}
        className={`relative inline-flex items-center justify-center w-6 h-6 rounded-md transition-colors shrink-0 ${
          isFiltered || open
            ? 'bg-[var(--brand-primary)] text-white'
            : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200/70'
        }`}
      >
        <Filter className="w-3 h-3" />
        {isFiltered && !open && (
          <span className="sr-only">Active filter on {label}</span>
        )}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid={`col-filter-popover-${columnId}`}
            style={{
              top: popoverPos.top,
              left: popoverPos.left,
              maxHeight: popoverPos.maxHeight,
            }}
            className="fixed z-[120] w-72 overflow-y-auto rounded-xl bg-white border border-slate-200 shadow-xl p-3 text-left normal-case tracking-normal font-normal text-slate-700"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-slate-100">
              <span className="text-xs font-semibold text-slate-900 truncate">{label}</span>
              <div className="flex items-center gap-1 shrink-0">
                {(isFiltered || isSorted) && (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeRule(columnId, null);
                      if (isSorted) onChangeSort(null);
                      setOptionSearch('');
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-red-600 hover:bg-red-50 transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close column filter"
                className="w-6 h-6 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Sort Controls */}
          <div className="grid grid-cols-2 gap-1.5 mb-3">
            <button
              type="button"
              onClick={() =>
                onChangeSort(
                  isSorted && sortDir === 'asc' ? null : { columnId, direction: 'asc', kind }
                )
              }
              className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                isSorted && sortDir === 'asc'
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-primary)]'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <ArrowUp className="w-3 h-3" />
              {sortLabels.asc}
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeSort(
                  isSorted && sortDir === 'desc' ? null : { columnId, direction: 'desc', kind }
                )
              }
              className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                isSorted && sortDir === 'desc'
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-primary)]'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <ArrowDown className="w-3 h-3" />
              {sortLabels.desc}
            </button>
          </div>

          {/* Contains Text Input */}
          <div className="mb-2.5">
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Contains
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={rule?.query || ''}
                onChange={(e) => updateRule({ query: e.target.value })}
                placeholder={`Filter ${label.toLowerCase()}…`}
                className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          {/* Numeric / Sequence Range */}
          {showNumericRange && (
            <div className="mb-2.5">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                {kind === 'sequence' ? 'Sequence Range' : 'Number Range'}
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  step="any"
                  value={rule?.minNumber || ''}
                  onChange={(e) => updateRule({ minNumber: e.target.value })}
                  placeholder="Min"
                  className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs tabular-nums focus:outline-none focus:border-[var(--brand-primary)]"
                />
                <input
                  type="number"
                  step="any"
                  value={rule?.maxNumber || ''}
                  onChange={(e) => updateRule({ maxNumber: e.target.value })}
                  placeholder="Max"
                  className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs tabular-nums focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
            </div>
          )}

          {/* Date Range */}
          {showDateRange && (
            <div className="mb-2.5">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Date Range
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="date"
                  value={rule?.dateFrom || ''}
                  onChange={(e) => updateRule({ dateFrom: e.target.value })}
                  aria-label={`${label} from date`}
                  className="h-8 px-2 rounded-lg border border-slate-200 text-[11px] focus:outline-none focus:border-[var(--brand-primary)]"
                />
                <input
                  type="date"
                  value={rule?.dateTo || ''}
                  onChange={(e) => updateRule({ dateTo: e.target.value })}
                  aria-label={`${label} to date`}
                  className="h-8 px-2 rounded-lg border border-slate-200 text-[11px] focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
            </div>
          )}

          {/* Time Range */}
          {showTimeRange && (
            <div className="mb-2.5">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Time Range
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="time"
                  value={rule?.timeFrom || ''}
                  onChange={(e) => updateRule({ timeFrom: e.target.value })}
                  aria-label={`${label} from time`}
                  className="h-8 px-2 rounded-lg border border-slate-200 text-[11px] focus:outline-none focus:border-[var(--brand-primary)]"
                />
                <input
                  type="time"
                  value={rule?.timeTo || ''}
                  onChange={(e) => updateRule({ timeTo: e.target.value })}
                  aria-label={`${label} to time`}
                  className="h-8 px-2 rounded-lg border border-slate-200 text-[11px] focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
            </div>
          )}

          {/* Exact Value Multi-Select */}
          {showMultiSelect && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-medium text-slate-500">
                  Values ({uniqueValues.length})
                </label>
                {rule?.selectedValues && rule.selectedValues.length > 0 && (
                  <button
                    type="button"
                    onClick={() => updateRule({ selectedValues: undefined })}
                    className="text-[11px] font-medium text-[var(--brand-primary)] hover:underline"
                  >
                    Clear ({rule.selectedValues.length})
                  </button>
                )}
              </div>
              {uniqueValues.length > 8 && (
                <input
                  type="text"
                  value={optionSearch}
                  onChange={(e) => setOptionSearch(e.target.value)}
                  placeholder="Find value…"
                  className="w-full h-7 px-2 mb-1.5 rounded-md border border-slate-200 text-[11px] focus:outline-none focus:border-[var(--brand-primary)]"
                />
              )}
              <div className="max-h-36 overflow-y-auto space-y-0.5 border border-slate-100 rounded-lg p-1 bg-slate-50/50">
                {filteredUniqueValues.length === 0 ? (
                  <p className="text-[11px] text-slate-400 text-center py-2">No matching values</p>
                ) : (
                  filteredUniqueValues.map((val) => {
                    const checked = Boolean(rule?.selectedValues?.includes(val));
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => toggleSelectedValue(val)}
                        className={`w-full flex items-center gap-2 px-2 py-1 rounded-md text-xs text-left transition-colors ${
                          checked
                            ? 'bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] font-medium'
                            : 'text-slate-700 hover:bg-white'
                        }`}
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {checked && <Check className="w-2.5 h-2.5" />}
                        </span>
                        <span className="truncate">{val}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

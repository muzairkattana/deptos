import React, { useRef } from 'react';
import {
  Calendar,
  Check,
  Clock,
  FileText,
  Globe,
  Mail,
  MapPin,
  Phone,
  Star,
  Upload,
  X,
} from 'lucide-react';
import type { FormField, RecordAttachment } from '../types';
import {
  getCleanFieldOptions,
  isValidEmailAddress,
  joinDateTimeValue,
  parseCheckboxSelections,
  sanitizeNumberInput,
  sanitizePhoneInput,
  splitDateTimeValue,
  toggleCheckboxSelection,
} from '../utils/formFieldValidation';
import { readAndCompressImage } from '../utils/imageUpload';

interface DynamicFormFieldInputProps {
  field: FormField;
  inputId: string;
  value: string;
  error?: string;
  defaultVenue?: string;
  attachment?: RecordAttachment;
  optionStatuses?: Record<string, { used: number; limit: number; remaining: number; full: boolean }>;
  onChange: (nextValue: string) => void;
  onAttachmentChange?: (attachment: RecordAttachment | null) => void;
  onError?: (message: string) => void;
}

function triggerNativePicker(input: HTMLInputElement | null) {
  if (!input) return;
  try {
    const pickerInput = input as HTMLInputElement & { showPicker?: () => void };
    if (typeof pickerInput.showPicker === 'function') {
      pickerInput.showPicker();
      return;
    }
  } catch {
    // Fallback to focus/click on browsers that restrict showPicker
  }
  input.focus();
  input.click();
}

export const DynamicFormFieldInput: React.FC<DynamicFormFieldInputProps> = ({
  field,
  inputId,
  value,
  error,
  defaultVenue,
  attachment,
  optionStatuses,
  onChange,
  onAttachmentChange,
  onError,
}) => {
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const timeInputRef = useRef<HTMLInputElement | null>(null);

  const options = getCleanFieldOptions(field.options);

  if (field.type === 'dropdown') {
    return (
      <select
        id={inputId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
      >
        <option value="">Select {field.label || 'an option'}…</option>
        {options.map((opt, idx) => {
          const st = optionStatuses?.[opt];
          const suffix = st
            ? st.full
              ? ` (FULL · ${st.used}/${st.limit})`
              : ` (${st.remaining} of ${st.limit} seats left)`
            : '';
          return (
            <option key={`${opt}-${idx}`} value={opt} disabled={Boolean(st?.full)}>
              {opt}
              {suffix}
            </option>
          );
        })}
      </select>
    );
  }

  if (field.type === 'radio') {
    return (
      <div
        role="radiogroup"
        aria-label={field.label || 'Multiple Choice'}
        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
      >
        {options.map((opt, idx) => {
          const selected = value === opt;
          const st = optionStatuses?.[opt];
          const isFull = Boolean(st?.full);
          return (
            <button
              key={`${opt}-${idx}`}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={isFull}
              onClick={() => {
                if (!isFull) onChange(opt);
              }}
              className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-left text-xs font-semibold flex items-center justify-between gap-2.5 transition-all ${
                isFull
                  ? 'border-red-200/80 bg-red-50/40 text-slate-400 cursor-not-allowed'
                  : selected
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] shadow-2xs active:scale-[0.99]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 active:scale-[0.99]'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    isFull
                      ? 'border-slate-200 bg-slate-100'
                      : selected
                        ? 'border-[var(--brand-primary)]'
                        : 'border-slate-300'
                  }`}
                >
                  {selected && !isFull && (
                    <span className="w-2 h-2 rounded-full bg-[var(--brand-primary)]" />
                  )}
                </span>
                <span className={`break-words ${isFull ? 'line-through' : ''}`}>{opt}</span>
              </span>
              {st && (
                <span
                  className={`text-[10.5px] font-mono-tabular font-bold shrink-0 ${
                    isFull ? 'text-red-600' : 'text-emerald-700'
                  }`}
                >
                  {isFull ? 'FULL' : `${st.remaining}/${st.limit} left`}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  if (field.type === 'checkbox') {
    const selectedItems = parseCheckboxSelections(value);
    return (
      <div
        role="group"
        aria-label={field.label || 'Checkboxes'}
        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
      >
        {options.map((opt, idx) => {
          const checked = selectedItems.includes(opt);
          return (
            <button
              key={`${opt}-${idx}`}
              type="button"
              role="checkbox"
              aria-checked={checked}
              onClick={() => onChange(toggleCheckboxSelection(value, opt))}
              className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-left text-xs font-semibold flex items-center gap-2.5 transition-all active:scale-[0.99] ${
                checked
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] shadow-2xs'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                  checked
                    ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                    : 'border-slate-300 bg-white'
                }`}
              >
                {checked && <Check className="w-3 h-3" />}
              </span>
              <span className="break-words">{opt}</span>
            </button>
          );
        })}
      </div>
    );
  }

  if (field.type === 'textarea') {
    return (
      <textarea
        id={inputId}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder || `Write your ${field.label.toLowerCase()}…`}
        className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 leading-relaxed focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
      />
    );
  }

  if (field.type === 'phone') {
    return (
      <div className="space-y-1">
        <div className="relative flex items-center">
          <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
          <input
            id={inputId}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={value}
            onChange={(e) => onChange(sanitizePhoneInput(e.target.value))}
            placeholder={field.placeholder || '+92 300 1234567'}
            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm font-mono-tabular text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
          />
        </div>
        {!error && (
          <p className="text-[11px] text-slate-500">
            Numbers and phone signs (+, -, spaces) only
          </p>
        )}
      </div>
    );
  }

  if (field.type === 'email') {
    const trimmed = value.trim();
    const showFormatHint = trimmed.length > 0 && !isValidEmailAddress(trimmed) && !error;
    return (
      <div className="space-y-1">
        <div className="relative flex items-center">
          <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
          <input
            id={inputId}
            type="email"
            inputMode="email"
            autoComplete="email"
            value={value}
            onChange={(e) => onChange(e.target.value.replace(/\s+/g, ''))}
            placeholder={field.placeholder || 'name@gmail.com'}
            className={`w-full min-h-[44px] rounded-xl border bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--brand-soft-bg)] ${
              showFormatHint
                ? 'border-amber-400 focus:border-amber-500'
                : 'border-slate-200 focus:border-[var(--brand-primary)]'
            }`}
          />
        </div>
        {showFormatHint && (
          <p className="text-[11px] text-amber-700 font-medium">
            Include @ and a valid email domain (e.g., name@gmail.com)
          </p>
        )}
      </div>
    );
  }

  if (field.type === 'number') {
    return (
      <input
        id={inputId}
        type="text"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(sanitizeNumberInput(e.target.value))}
        placeholder={field.placeholder || 'Enter numbers only'}
        className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-mono-tabular text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
      />
    );
  }

  if (field.type === 'date') {
    return (
      <div className="flex items-center gap-2">
        <input
          ref={dateInputRef}
          id={inputId}
          type="date"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
        />
        <button
          type="button"
          onClick={() => triggerNativePicker(dateInputRef.current)}
          aria-label={`Open calendar for ${field.label}`}
          title="Open Calendar"
          className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] hover:border-[var(--brand-border)] text-[var(--brand-primary)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors"
        >
          <Calendar className="w-4 h-4" />
          <span className="hidden sm:inline">Calendar</span>
        </button>
      </div>
    );
  }

  if (field.type === 'time') {
    return (
      <div className="flex items-center gap-2">
        <input
          ref={timeInputRef}
          id={inputId}
          type="time"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
        />
        <button
          type="button"
          onClick={() => triggerNativePicker(timeInputRef.current)}
          aria-label={`Open clock for ${field.label}`}
          title="Open Clock"
          className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] hover:border-[var(--brand-border)] text-[var(--brand-primary)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors"
        >
          <Clock className="w-4 h-4" />
          <span className="hidden sm:inline">Clock</span>
        </button>
      </div>
    );
  }

  if (field.type === 'datetime') {
    const { datePart, timePart } = splitDateTimeValue(value);
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="flex items-center gap-1.5">
          <input
            ref={dateInputRef}
            id={inputId}
            type="date"
            aria-label={`${field.label} date`}
            value={datePart}
            onChange={(e) => onChange(joinDateTimeValue(e.target.value, timePart))}
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
          />
          <button
            type="button"
            onClick={() => triggerNativePicker(dateInputRef.current)}
            aria-label={`Open calendar for ${field.label}`}
            title="Pick Date"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] inline-flex items-center justify-center shrink-0 transition-colors"
          >
            <Calendar className="w-4 h-4" />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            ref={timeInputRef}
            id={`${inputId}-time`}
            type="time"
            aria-label={`${field.label} time`}
            value={timePart}
            onChange={(e) => onChange(joinDateTimeValue(datePart, e.target.value))}
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
          />
          <button
            type="button"
            onClick={() => triggerNativePicker(timeInputRef.current)}
            aria-label={`Open clock for ${field.label}`}
            title="Pick Time"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 bg-slate-50 hover:bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] inline-flex items-center justify-center shrink-0 transition-colors"
          >
            <Clock className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  if (field.type === 'rating') {
    const ratingNum = Number(value) || 0;
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
        <div role="radiogroup" aria-label={field.label || 'Rating'} className="flex items-center gap-1.5">
          {[1, 2, 3, 4, 5].map((star) => {
            const active = star <= ratingNum;
            return (
              <button
                key={star}
                type="button"
                role="radio"
                aria-checked={ratingNum === star}
                aria-label={`${star} star${star === 1 ? '' : 's'}`}
                onClick={() => onChange(String(star))}
                className={`min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center transition-all active:scale-95 ${
                  active
                    ? 'bg-amber-50 text-amber-500 border border-amber-200'
                    : 'text-slate-300 hover:text-amber-400 hover:bg-slate-50 border border-transparent'
                }`}
              >
                <Star className={`w-5 h-5 ${active ? 'fill-amber-400' : ''}`} />
              </button>
            );
          })}
        </div>
        <span className="text-xs font-mono-tabular font-semibold text-slate-600 shrink-0">
          {ratingNum > 0 ? `${ratingNum} / 5` : 'Tap to rate'}
        </span>
      </div>
    );
  }

  if (field.type === 'url') {
    return (
      <div className="relative flex items-center">
        <Globe className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
        <input
          id={inputId}
          type="url"
          inputMode="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder || 'https://example.com'}
          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
        />
      </div>
    );
  }

  if (field.type === 'file') {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 hover:border-[var(--brand-primary)] transition-colors p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0 overflow-hidden">
              {attachment?.dataUrl ? (
                <img
                  src={attachment.dataUrl}
                  alt={attachment.name}
                  className="w-full h-full object-cover"
                />
              ) : value ? (
                <FileText className="w-4 h-4 text-[var(--brand-primary)]" />
              ) : (
                <Upload className="w-4 h-4 text-slate-500" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-800 truncate">
                {value || field.placeholder || 'Choose a file to upload'}
              </p>
              <p className="text-[11px] text-slate-500">
                PDF, Word, Excel, CSV, or Image · max 8 MB
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <label
              htmlFor={inputId}
              className="min-h-[40px] px-3.5 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              {value ? 'Replace File' : 'Upload File'}
              <input
                id={inputId}
                type="file"
                accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size > 8 * 1024 * 1024) {
                    onError?.('File must be 8 MB or smaller.');
                    return;
                  }
                  const kb = Math.max(1, Math.round(file.size / 1024));
                  const sizeLabel =
                    kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
                  onChange(`${file.name} (${sizeLabel})`);
                  if (file.type.startsWith('image/')) {
                    try {
                      const compressed = await readAndCompressImage(file, 'document');
                      onAttachmentChange?.(compressed);
                    } catch {
                      // Keep filename cleanly
                    }
                  } else {
                    onAttachmentChange?.(null);
                  }
                }}
              />
            </label>
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  onAttachmentChange?.(null);
                }}
                aria-label={`Remove uploaded file for ${field.label}`}
                className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 bg-white hover:bg-red-50 hover:text-red-600 text-slate-500 inline-flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (field.type === 'location') {
    return (
      <div className="relative flex items-center">
        <MapPin className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
        <input
          id={inputId}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder || defaultVenue || 'Enter room, lab, or hall name'}
          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
        />
      </div>
    );
  }

  return (
    <input
      id={inputId}
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
      className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] focus:ring-2 focus:ring-[var(--brand-soft-bg)]"
    />
  );
};

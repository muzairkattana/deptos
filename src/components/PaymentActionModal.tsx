import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileImage,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import type {
  DeptForm,
  DeptSettings,
  FormRecord,
  PaymentMethod,
  RecordPaymentInfo,
} from '../types';
import { extractParticipantName, extractRecordPhone } from '../utils/deptLogic';
import {
  DEFAULT_PAYMENT_CURRENCY,
  PAYMENT_METHODS,
  buildPaymentWhatsAppNotice,
  detectPaymentFromRecordData,
  formatMoney,
  getEffectivePayment,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  resetRecordUnpaid,
  sanitizeAmount,
  sanitizeDecimalInput,
} from '../utils/paymentLedger';

export type PaymentModalInitialMode = 'pay' | 'repay';

interface PaymentActionModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  suggestedFeeAmount?: number;
  initialMode?: PaymentModalInitialMode;
  onClose: () => void;
  onSavePayment: (record: FormRecord, nextPayment: RecordPaymentInfo) => void;
}

export const PaymentActionModal: React.FC<PaymentActionModalProps> = ({
  open,
  form,
  record,
  settings,
  suggestedFeeAmount = 0,
  initialMode = 'pay',
  onClose,
  onSavePayment,
}) => {
  const [mode, setMode] = useState<'pay' | 'repay' | 'unpaid'>(initialMode);
  const [amountInput, setAmountInput] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [showOptionalDetails, setShowOptionalDetails] = useState(false);
  const [userEditedAmount, setUserEditedAmount] = useState(false);
  // Tracks the active modal session (recordId + initialMode) so background cloud syncs
  // or parent re-renders NEVER wipe typed amounts or snap Repay/Unpaid back to Pay.
  const initializedSessionKeyRef = useRef<string | null>(null);

  const paymentConfig = normalizeFormPaymentConfig(form?.paymentConfig);
  const detected = useMemo(
    () => (record ? detectPaymentFromRecordData(record, form) : null),
    [record, form]
  );
  const currency = detected?.currency || paymentConfig.currency || DEFAULT_PAYMENT_CURRENCY;
  const currentPayment = record
    ? getEffectivePayment(record)
    : { status: 'Unpaid' as const, amountPaid: 0 };

  const bestSuggestedAmount = useMemo(() => {
    if (detected?.amount && detected.amount > 0) return detected.amount;
    if (paymentConfig.amount > 0) return paymentConfig.amount;
    if (suggestedFeeAmount > 0) return suggestedFeeAmount;
    return 0;
  }, [detected?.amount, paymentConfig.amount, suggestedFeeAmount]);

  useEffect(() => {
    if (!open || !record) {
      initializedSessionKeyRef.current = null;
      return;
    }

    const sessionKey = `${record.id}::${initialMode}`;
    if (initializedSessionKeyRef.current === sessionKey) {
      return;
    }
    initializedSessionKeyRef.current = sessionKey;
    setUserEditedAmount(false);

    const eff = getEffectivePayment(record);
    const det = detectPaymentFromRecordData(record, form);
    const fallbackFee =
      det.amount > 0
        ? det.amount
        : paymentConfig.amount > 0
          ? paymentConfig.amount
          : suggestedFeeAmount > 0
            ? suggestedFeeAmount
            : eff.amountPaid;

    if (initialMode === 'repay' || eff.status === 'Refunded') {
      setMode('repay');
      const refundVal = eff.refundAmount ?? (eff.amountPaid > 0 ? eff.amountPaid : fallbackFee);
      setAmountInput(refundVal > 0 ? String(refundVal) : '');
      setMethod(eff.refundMethod || eff.paymentMethod || det.method || 'EasyPaisa');
      const refVal = eff.refundReference || '';
      const noteVal = eff.note || '';
      setReference(refVal);
      setNote(noteVal);
      setShowOptionalDetails(Boolean(refVal || noteVal));
    } else {
      setMode('pay');
      const payVal = eff.amountPaid > 0 ? eff.amountPaid : fallbackFee;
      setAmountInput(payVal > 0 ? String(payVal) : '');
      setMethod(eff.paymentMethod || det.method || 'Cash');
      const refVal = eff.paymentReference || det.reference || '';
      const noteVal = eff.note || '';
      setReference(refVal);
      setNote(noteVal);
      setShowOptionalDetails(Boolean(refVal || noteVal));
    }
    // Intentionally initialize only when opening for a new record/mode session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record?.id, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !record || !form) return null;

  const participantName = extractParticipantName(record, form);
  const participantPhone = extractRecordPhone(record, form);
  const regNo = record.data.regNo || record.id;

  const isSafeReceiptImageUrl = (raw?: string): boolean => {
    const val = String(raw || '').trim();
    return (
      /^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,[a-z0-9+/=\s]+$/i.test(val) ||
      /^https?:\/\//i.test(val)
    );
  };
  const proofAttachments = (record.attachments || []).filter(
    (att) =>
      isSafeReceiptImageUrl(att.dataUrl) ||
      att.kind === 'screenshot' ||
      att.kind === 'photo' ||
      /receipt|slip|proof|payment|fee|challan|screenshot/i.test(att.name || '')
  );
  const primaryImageProof = proofAttachments.find((att) => isSafeReceiptImageUrl(att.dataUrl));

  const quickPresets = Array.from(
    new Set(
      [
        detected?.amount && detected.amount > 0 ? detected.amount : null,
        paymentConfig.amount > 0 ? paymentConfig.amount : null,
        suggestedFeeAmount > 0 ? suggestedFeeAmount : null,
        500,
        1000,
        1500,
        2000,
      ].filter((v): v is number => typeof v === 'number' && v > 0)
    )
  ).slice(0, 5);

  const handleModeSwitch = (nextMode: 'pay' | 'repay' | 'unpaid') => {
    setMode(nextMode);
    if (nextMode === 'pay') {
      if (!userEditedAmount || !amountInput.trim()) {
        const val = currentPayment.amountPaid > 0 ? currentPayment.amountPaid : bestSuggestedAmount;
        setAmountInput(val > 0 ? String(val) : '');
      }
      setMethod(currentPayment.paymentMethod || detected?.method || 'Cash');
      setReference(currentPayment.paymentReference || detected?.reference || '');
    } else if (nextMode === 'repay') {
      if (!userEditedAmount || !amountInput.trim()) {
        const val =
          currentPayment.refundAmount ??
          (currentPayment.amountPaid > 0 ? currentPayment.amountPaid : bestSuggestedAmount);
        setAmountInput(val > 0 ? String(val) : '');
      }
      setMethod(currentPayment.refundMethod || currentPayment.paymentMethod || detected?.method || 'EasyPaisa');
      setReference(currentPayment.refundReference || '');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'unpaid') {
      onSavePayment(record, resetRecordUnpaid());
      onClose();
      return;
    }

    const parsedAmount = sanitizeAmount(amountInput);
    if (mode === 'pay') {
      const next = markRecordPaid(record.payment, {
        amountPaid: parsedAmount,
        method,
        reference,
        note,
      });
      onSavePayment(record, next);
      onClose();
      return;
    }

    const next = markRecordRefunded(record.payment, {
      refundAmount: parsedAmount,
      method,
      reference,
      note,
    });
    onSavePayment(record, next);
    onClose();
  };

  const whatsappPreviewUrl = participantPhone
    ? buildPaymentWhatsAppNotice({
        phone: participantPhone,
        participantName,
        formTitle: form.title,
        departmentName: settings.departmentName,
        payment:
          mode === 'repay'
            ? markRecordRefunded(record.payment, {
                refundAmount: sanitizeAmount(amountInput),
                method,
                reference,
                note,
              })
            : mode === 'pay'
              ? markRecordPaid(record.payment, {
                  amountPaid: sanitizeAmount(amountInput),
                  method,
                  reference,
                  note,
                })
              : resetRecordUnpaid(),
        feeAmount: bestSuggestedAmount,
        currency,
      })
    : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
      data-testid="payment-action-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-[26px] sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Mobile grab handle */}
        <div className="sm:hidden w-10 h-1 bg-slate-200 rounded-full mx-auto mt-2.5 shrink-0" />

        {/* Pinned Header */}
        <div className="px-4 sm:px-5 pt-3 pb-3 border-b border-slate-100 flex items-center justify-between gap-2.5 shrink-0 bg-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="payment-modal-title"
                className="text-sm sm:text-[15px] font-bold text-slate-900 truncate leading-tight"
              >
                {participantName}
              </h2>
              <p className="text-[11px] text-slate-500 font-mono-tabular truncate mt-0.5">
                {regNo} ·{' '}
                <strong
                  className={
                    currentPayment.status === 'Refunded'
                      ? 'text-sky-700'
                      : currentPayment.status === 'Paid'
                        ? 'text-emerald-700'
                        : 'text-rose-600'
                  }
                >
                  {currentPayment.status === 'Refunded' ? 'Repaid' : currentPayment.status}
                </strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment modal"
            className="min-h-[38px] min-w-[38px] rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form wraps pinned switcher, scrollable middle body, and pinned footer */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Pinned Mode Switcher */}
          <div className="px-4 sm:px-5 pt-3 pb-2 bg-white shrink-0">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100">
              <button
                type="button"
                data-testid="payment-mode-pay"
                onClick={() => handleModeSwitch('pay')}
                className={`min-h-[38px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-all ${
                  mode === 'pay'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
                Paid
              </button>
              <button
                type="button"
                data-testid="payment-mode-repay"
                onClick={() => handleModeSwitch('repay')}
                className={`min-h-[38px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-all ${
                  mode === 'repay'
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                Refund
              </button>
              <button
                type="button"
                data-testid="payment-mode-unpaid"
                onClick={() => handleModeSwitch('unpaid')}
                className={`min-h-[38px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-all ${
                  mode === 'unpaid'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                Unpaid
              </button>
            </div>
          </div>

          {/* Scrollable Content Area (never clips under header or footer) */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-2.5 space-y-3.5">
            {/* Auto-Detected Form Payment Strip */}
            {detected?.detected && mode !== 'unpaid' && (
              <div
                data-testid="modal-detected-payment-banner"
                className="rounded-xl bg-amber-50/90 border border-amber-200 px-3 py-2.5 text-xs text-amber-950 flex items-start justify-between gap-2"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="font-bold text-amber-950 leading-snug">
                      Detected from submission
                      {detected.amount > 0 ? `: ${formatMoney(detected.amount, detected.currency)}` : ''}
                    </p>
                    <p className="text-[11px] text-amber-800 truncate mt-0.5">
                      {[
                        detected.method,
                        detected.reference ? `Ref: ${detected.reference}` : null,
                        detected.hasProofAttachment ? 'Slip attached' : null,
                        !detected.method && !detected.reference && detected.rawSnippet
                          ? detected.rawSnippet
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Payment entry found in form data'}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Inline Payment Proof / Receipt Preview (verify slip right inside modal) */}
            {primaryImageProof && (
              <div
                data-testid="modal-payment-proof-preview"
                className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <FileImage className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                    <span className="truncate">Attached Slip: {primaryImageProof.name}</span>
                  </span>
                  <a
                    href={primaryImageProof.dataUrl}
                    download={primaryImageProof.name}
                    className="text-[var(--brand-primary)] hover:underline shrink-0"
                  >
                    Download
                  </a>
                </div>
                <img
                  src={primaryImageProof.dataUrl}
                  alt={`Payment proof uploaded by ${participantName}`}
                  className="w-full max-h-40 object-contain rounded-lg border border-slate-200 bg-white"
                />
              </div>
            )}

            {mode === 'unpaid' ? (
              <div className="rounded-xl bg-rose-50/80 border border-rose-200 p-3.5 text-xs text-rose-900 space-y-1">
                <p className="font-bold">Reset to Unpaid</p>
                <p className="text-rose-700 leading-relaxed">
                  Clears recorded payment and refund amounts for this participant.
                </p>
              </div>
            ) : (
              <>
                {mode === 'repay' && (
                  <div className="rounded-xl bg-sky-50/85 border border-sky-200 px-3 py-2.5 text-xs text-sky-950">
                    <p className="font-bold">University Refund (Repay Student)</p>
                    <p className="text-[11px] text-sky-800 mt-0.5">
                      {currentPayment.amountPaid > 0
                        ? `Paid ${formatMoney(currentPayment.amountPaid, currency)}${
                            currentPayment.paymentMethod ? ` via ${currentPayment.paymentMethod}` : ''
                          }. Confirm amount sent back.`
                        : 'Enter the amount reimbursed back to this participant.'}
                    </p>
                  </div>
                )}

                {/* Amount Input + Quick Tap Presets */}
                <div className="space-y-2">
                  <label
                    htmlFor="payment-amount-input"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    {mode === 'repay' ? `Refund Amount (${currency})` : `Amount Paid (${currency})`}
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 font-mono-tabular">
                      {currency}
                    </span>
                    <input
                      id="payment-amount-input"
                      data-testid="payment-amount-input"
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      required
                      value={amountInput}
                      onChange={(e) => {
                        setUserEditedAmount(true);
                        setAmountInput(sanitizeDecimalInput(e.target.value));
                      }}
                      placeholder={bestSuggestedAmount > 0 ? String(bestSuggestedAmount) : 'Enter amount'}
                      className="w-full min-h-[44px] pl-14 pr-3.5 rounded-xl border border-slate-200 bg-white text-base font-bold font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                  {/* 1-Tap Quick Amount Chips */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {quickPresets.map((preset) => {
                      const active = amountInput.trim() !== '' && sanitizeAmount(amountInput) === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            setUserEditedAmount(true);
                            setAmountInput(String(preset));
                          }}
                          className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-mono-tabular font-semibold transition-colors whitespace-nowrap ${
                            active
                              ? mode === 'repay'
                                ? 'bg-sky-50 border-sky-400 text-sky-900'
                                : 'bg-emerald-50 border-emerald-400 text-emerald-900'
                              : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {preset.toLocaleString('en-US')}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Compact Payment / Refund Method Selector */}
                <div>
                  <p className="text-xs font-semibold text-slate-700 mb-1.5">
                    {mode === 'repay' ? 'Refund Sent Via' : 'Payment Received Via'}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {PAYMENT_METHODS.map((m) => {
                      const active = method === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setMethod(m)}
                          className={`min-h-[36px] px-3 rounded-xl border text-xs font-semibold transition-all whitespace-nowrap ${
                            active
                              ? mode === 'repay'
                                ? 'bg-sky-50 border-sky-500 text-sky-900 ring-1 ring-sky-200'
                                : 'bg-emerald-50 border-emerald-500 text-emerald-900 ring-1 ring-emerald-200'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {m}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Collapsible Optional Receipt / Note so mobile fits effortlessly */}
                <div className="pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowOptionalDetails((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 py-1"
                  >
                    {showOptionalDetails ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {showOptionalDetails
                        ? 'Hide Receipt ID & Note'
                        : 'Add Receipt / Txn ID or Note (Optional)'}
                    </span>
                  </button>

                  {showOptionalDetails && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2">
                      <div>
                        <label
                          htmlFor="payment-ref-input"
                          className="block text-[11px] font-semibold text-slate-600 mb-1"
                        >
                          Receipt / Txn ID
                        </label>
                        <input
                          id="payment-ref-input"
                          type="text"
                          value={reference}
                          onChange={(e) => setReference(e.target.value)}
                          placeholder="e.g., EP-40921"
                          className="w-full min-h-[40px] rounded-xl border border-slate-200 px-3 text-xs text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="payment-note-input"
                          className="block text-[11px] font-semibold text-slate-600 mb-1"
                        >
                          Coordinator Note
                        </label>
                        <input
                          id="payment-note-input"
                          type="text"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder={mode === 'repay' ? 'Returned from uni grant' : 'Bus seat confirmed'}
                          className="w-full min-h-[40px] rounded-xl border border-slate-200 px-3 text-xs text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Direct WhatsApp Notification Helper */}
            {whatsappPreviewUrl && (
              <a
                href={whatsappPreviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[38px] px-3 rounded-xl border border-emerald-200 bg-emerald-50/80 hover:bg-emerald-100/80 text-emerald-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {mode === 'repay'
                    ? 'Notify Refund on WhatsApp'
                    : mode === 'pay'
                      ? 'Send Receipt on WhatsApp'
                      : 'Send Fee Reminder on WhatsApp'}
                </span>
              </a>
            )}
          </div>

          {/* Pinned Bottom Action Footer — always visible on mobile & single-line buttons */}
          <div className="px-4 sm:px-5 py-3 border-t border-slate-100 bg-white grid grid-cols-2 gap-2.5 shrink-0 pb-safe">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="payment-save-btn"
              className={`min-h-[44px] px-3 rounded-xl text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors whitespace-nowrap ${
                mode === 'repay'
                  ? 'bg-sky-600 hover:bg-sky-700'
                  : mode === 'unpaid'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {mode === 'repay'
                  ? 'Confirm Repaid'
                  : mode === 'unpaid'
                    ? 'Mark Unpaid'
                    : 'Confirm Paid'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

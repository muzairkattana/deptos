import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  MessageSquare,
  RotateCcw,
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
  formatMoney,
  getEffectivePayment,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  resetRecordUnpaid,
  sanitizeAmount,
} from '../utils/paymentLedger';

export type PaymentModalInitialMode = 'pay' | 'repay';

interface PaymentActionModalProps {
  open: boolean;
  form: DeptForm | null;
  record: FormRecord | null;
  settings: DeptSettings;
  initialMode?: PaymentModalInitialMode;
  onClose: () => void;
  onSavePayment: (record: FormRecord, nextPayment: RecordPaymentInfo) => void;
}

export const PaymentActionModal: React.FC<PaymentActionModalProps> = ({
  open,
  form,
  record,
  settings,
  initialMode = 'pay',
  onClose,
  onSavePayment,
}) => {
  const [mode, setMode] = useState<'pay' | 'repay' | 'unpaid'>(initialMode);
  const [amountInput, setAmountInput] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');

  const paymentConfig = normalizeFormPaymentConfig(form?.paymentConfig);
  const currency = paymentConfig.currency || DEFAULT_PAYMENT_CURRENCY;
  const currentPayment = record ? getEffectivePayment(record) : { status: 'Unpaid' as const, amountPaid: 0 };

  useEffect(() => {
    if (!open || !record) return;
    const eff = getEffectivePayment(record);
    const defaultFee = paymentConfig.amount > 0 ? paymentConfig.amount : eff.amountPaid;

    if (initialMode === 'repay') {
      setMode('repay');
      setAmountInput(String(eff.refundAmount ?? (eff.amountPaid > 0 ? eff.amountPaid : defaultFee) ?? ''));
      setMethod(eff.refundMethod || eff.paymentMethod || 'EasyPaisa');
      setReference(eff.refundReference || '');
      setNote(eff.note || '');
    } else if (eff.status === 'Refunded') {
      setMode('repay');
      setAmountInput(String(eff.refundAmount ?? eff.amountPaid ?? defaultFee ?? ''));
      setMethod(eff.refundMethod || 'EasyPaisa');
      setReference(eff.refundReference || '');
      setNote(eff.note || '');
    } else {
      setMode('pay');
      setAmountInput(String(eff.amountPaid > 0 ? eff.amountPaid : defaultFee || ''));
      setMethod(eff.paymentMethod || 'Cash');
      setReference(eff.paymentReference || '');
      setNote(eff.note || '');
    }
  }, [open, record?.id, initialMode, paymentConfig.amount]);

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

  const handleModeSwitch = (nextMode: 'pay' | 'repay' | 'unpaid') => {
    setMode(nextMode);
    if (nextMode === 'pay') {
      const val =
        currentPayment.amountPaid > 0
          ? currentPayment.amountPaid
          : paymentConfig.amount > 0
            ? paymentConfig.amount
            : '';
      setAmountInput(String(val));
      setMethod(currentPayment.paymentMethod || 'Cash');
      setReference(currentPayment.paymentReference || '');
    } else if (nextMode === 'repay') {
      const val =
        currentPayment.refundAmount ??
        (currentPayment.amountPaid > 0
          ? currentPayment.amountPaid
          : paymentConfig.amount > 0
            ? paymentConfig.amount
            : '');
      setAmountInput(String(val));
      setMethod(currentPayment.refundMethod || currentPayment.paymentMethod || 'EasyPaisa');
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
        feeAmount: paymentConfig.amount,
        currency,
      })
    : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
      data-testid="payment-action-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md max-h-[92dvh] flex flex-col rounded-t-[28px] sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden pb-safe">
        <div className="sm:hidden w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 shrink-0" />

        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
              <Wallet className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="payment-modal-title" className="text-sm sm:text-base font-bold text-slate-900 truncate">
                {participantName}
              </h2>
              <p className="text-[11px] text-slate-500 font-mono-tabular truncate">
                {regNo} · Currently{' '}
                <strong
                  className={
                    currentPayment.status === 'Refunded'
                      ? 'text-sky-700'
                      : currentPayment.status === 'Paid'
                        ? 'text-emerald-700'
                        : 'text-rose-600'
                  }
                >
                  {currentPayment.status}
                </strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment modal"
            className="min-h-[38px] min-w-[38px] rounded-xl text-slate-400 hover:bg-slate-100 flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Mode Switcher: Pay / Repay (Refund) / Unpaid */}
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-100">
            <button
              type="button"
              data-testid="payment-mode-pay"
              onClick={() => handleModeSwitch('pay')}
              className={`min-h-[40px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all ${
                mode === 'pay'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
              Pay
            </button>
            <button
              type="button"
              data-testid="payment-mode-repay"
              onClick={() => handleModeSwitch('repay')}
              className={`min-h-[40px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all ${
                mode === 'repay'
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              Repay
            </button>
            <button
              type="button"
              data-testid="payment-mode-unpaid"
              onClick={() => handleModeSwitch('unpaid')}
              className={`min-h-[40px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all ${
                mode === 'unpaid'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              Unpaid
            </button>
          </div>

          {mode === 'unpaid' ? (
            <div className="rounded-2xl bg-rose-50/80 border border-rose-200 p-4 text-xs text-rose-900 space-y-1">
              <p className="font-bold">Mark Participant as Unpaid</p>
              <p className="text-rose-700 leading-relaxed">
                Resets this participant&apos;s payment status back to <strong>Unpaid</strong> (clears recorded payment and refund amounts).
              </p>
            </div>
          ) : (
            <>
              {/* Context summary strip for Repay */}
              {mode === 'repay' && (
                <div className="rounded-2xl bg-sky-50/85 border border-sky-200 p-3.5 text-xs text-sky-950 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-bold">University Fund Refund (Repay Student)</p>
                    <p className="text-[11px] text-sky-800 mt-0.5">
                      {currentPayment.amountPaid > 0
                        ? `Student originally paid ${formatMoney(currentPayment.amountPaid, currency)}${
                            currentPayment.paymentMethod ? ` via ${currentPayment.paymentMethod}` : ''
                          }.`
                        : 'Record the amount being reimbursed back to this participant.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Amount Input */}
              <div>
                <label
                  htmlFor="payment-amount-input"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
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
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder={paymentConfig.amount > 0 ? String(paymentConfig.amount) : '0'}
                    className="w-full min-h-[46px] pl-14 pr-3.5 rounded-xl border border-slate-200 bg-white text-base font-bold font-mono-tabular text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>
              </div>

              {/* Payment / Refund Method Chips */}
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">
                  {mode === 'repay' ? 'Refund Sent Via' : 'Payment Received Via'}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {PAYMENT_METHODS.map((m) => {
                    const active = method === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMethod(m)}
                        className={`min-h-[38px] px-2.5 rounded-xl border text-xs font-semibold transition-all ${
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

              {/* Optional Reference & Note */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="payment-ref-input"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Receipt / Txn ID (Optional)
                  </label>
                  <input
                    id="payment-ref-input"
                    type="text"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="e.g., EP-40921"
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="payment-note-input"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Coordinator Note (Optional)
                  </label>
                  <input
                    id="payment-note-input"
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={mode === 'repay' ? 'e.g., Returned from uni grant' : 'e.g., Bus seat confirmed'}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>
              </div>
            </>
          )}

          {/* Direct WhatsApp Notification Helper */}
          {whatsappPreviewUrl && (
            <a
              href={whatsappPreviewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full min-h-[40px] px-3.5 rounded-xl border border-emerald-200 bg-emerald-50/80 hover:bg-emerald-100/80 text-emerald-800 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
              {mode === 'repay'
                ? 'Notify Student of Refund on WhatsApp'
                : mode === 'pay'
                  ? 'Send Payment Receipt on WhatsApp'
                  : 'Send Fee Reminder on WhatsApp'}
            </a>
          )}

          {/* Action Buttons */}
          <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="payment-save-btn"
              className={`min-h-[44px] rounded-xl text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors ${
                mode === 'repay'
                  ? 'bg-sky-600 hover:bg-sky-700'
                  : mode === 'unpaid'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {mode === 'repay'
                ? 'Confirm Refund (Repaid)'
                : mode === 'unpaid'
                  ? 'Set Unpaid'
                  : 'Confirm Payment (Paid)'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

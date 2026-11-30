import test from 'node:test';
import assert from 'node:assert/strict';
import type { FormRecord } from '../types';
import {
  buildPaymentWhatsAppNotice,
  computePaymentSummary,
  formatMoney,
  getEffectivePayment,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  resetRecordUnpaid,
} from './paymentLedger';

function makeRecord(id: string, payment?: FormRecord['payment']): FormRecord {
  return {
    id,
    formId: 'form-trip',
    submittedAt: '2026-11-30T08:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: `Student ${id}` },
    payment,
  };
}

test('getEffectivePayment defaults legacy records without payment object to Unpaid', () => {
  const rec = makeRecord('r1');
  const eff = getEffectivePayment(rec);
  assert.equal(eff.status, 'Unpaid');
  assert.equal(eff.amountPaid, 0);
});

test('markRecordPaid and markRecordRefunded transition cleanly and preserve original payment info', () => {
  const paid = markRecordPaid(undefined, {
    amountPaid: 1500,
    method: 'EasyPaisa',
    reference: 'EP-8821',
    paidAt: '2026-11-28T10:00:00.000Z',
  });
  assert.equal(paid.status, 'Paid');
  assert.equal(paid.amountPaid, 1500);
  assert.equal(paid.paymentMethod, 'EasyPaisa');
  assert.equal(paid.paymentReference, 'EP-8821');

  const refunded = markRecordRefunded(paid, {
    refundAmount: 1500,
    method: 'JazzCash',
    reference: 'JC-9912',
    note: 'University grant reimbursed',
    refundedAt: '2026-11-30T12:00:00.000Z',
  });
  assert.equal(refunded.status, 'Refunded');
  assert.equal(refunded.amountPaid, 1500);
  assert.equal(refunded.paymentMethod, 'EasyPaisa');
  assert.equal(refunded.refundAmount, 1500);
  assert.equal(refunded.refundMethod, 'JazzCash');
  assert.equal(refunded.refundReference, 'JC-9912');

  const reset = resetRecordUnpaid();
  assert.equal(reset.status, 'Unpaid');
  assert.equal(reset.amountPaid, 0);
});

test('computePaymentSummary calculates paid, unpaid, refunded counts and remaining balance accurately', () => {
  const records: FormRecord[] = [
    makeRecord('1'),
    makeRecord('2', markRecordPaid(undefined, { amountPaid: 2000, method: 'Cash' })),
    makeRecord('3', markRecordPaid(undefined, { amountPaid: 2000, method: 'EasyPaisa' })),
    makeRecord(
      '4',
      markRecordRefunded(
        markRecordPaid(undefined, { amountPaid: 2000, method: 'Bank Transfer' }),
        { refundAmount: 2000, method: 'Bank Transfer' }
      )
    ),
  ];

  const summary = computePaymentSummary(records, {
    enabled: true,
    amount: 2000,
    currency: 'PKR',
    refundable: true,
  });

  assert.equal(summary.totalParticipants, 4);
  assert.equal(summary.unpaidCount, 1);
  assert.equal(summary.paidCount, 2);
  assert.equal(summary.refundedCount, 1);
  assert.equal(summary.everPaidCount, 3);
  assert.equal(summary.totalCollected, 6000);
  assert.equal(summary.totalRefunded, 2000);
  assert.equal(summary.pendingRefundAmount, 4000);
  assert.equal(summary.outstandingToCollect, 2000);
  assert.equal(formatMoney(summary.totalCollected, summary.currency), 'PKR 6,000');
});

test('normalizeFormPaymentConfig guards negative numbers and builds WhatsApp refund notices', () => {
  const cfg = normalizeFormPaymentConfig({ enabled: true, amount: -50, currency: 'pkr' });
  assert.equal(cfg.amount, 0);
  assert.equal(cfg.currency, 'PKR');

  const refundUrl = buildPaymentWhatsAppNotice({
    phone: '03433885835',
    participantName: 'Ali Khan',
    formTitle: 'NUST Hackathon Trip',
    departmentName: 'Department of CS',
    payment: markRecordRefunded(
      markRecordPaid(undefined, { amountPaid: 1500, method: 'Cash' }),
      { refundAmount: 1500, method: 'EasyPaisa', reference: 'TX-42' }
    ),
    currency: 'PKR',
  });
  assert.ok(refundUrl);
  assert.ok(refundUrl.includes('wa.me/923433885835'));
  assert.ok(decodeURIComponent(refundUrl).includes('refunded via EasyPaisa'));
  assert.ok(decodeURIComponent(refundUrl).includes('PKR 1,500'));
});

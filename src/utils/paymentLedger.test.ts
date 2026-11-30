import test from 'node:test';
import assert from 'node:assert/strict';
import type { FormRecord } from '../types';
import {
  buildPaymentWhatsAppNotice,
  computePaymentSummary,
  detectPaymentFromRecordData,
  encodePaymentConfigMeta,
  encodePaymentMeta,
  extractCleanSubmissionDataAndPayment,
  extractPaymentConfigFromFormDoc,
  formatMoney,
  getEffectivePayment,
  hasAnyPaymentActivity,
  inferSuggestedFeeAmount,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  PAYMENT_CONFIG_BRANDING_META_KEY,
  PAYMENT_DATA_META_KEY,
  resetRecordUnpaid,
  resolveQuickPayParams,
  sanitizeDecimalInput,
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

test('embedded Firestore payment metadata round-trips cleanly and strips reserved key from form data', () => {
  const refunded = markRecordRefunded(
    markRecordPaid(undefined, {
      amountPaid: 1500,
      method: 'EasyPaisa',
      reference: 'EP-101',
      paidAt: '2026-11-29T09:00:00.000Z',
    }),
    {
      refundAmount: 1500,
      method: 'JazzCash',
      reference: 'JC-202',
      note: 'Returned from university travel grant',
      refundedAt: '2026-11-30T10:00:00.000Z',
    }
  );
  const encoded = encodePaymentMeta(refunded);
  assert.ok(encoded && encoded.length < 1000);

  const rawFirestoreData = {
    fullName: 'Zara Mansoor',
    regNo: 'CS-2026-042',
    [PAYMENT_DATA_META_KEY]: encoded,
  };

  const { data, payment } = extractCleanSubmissionDataAndPayment(rawFirestoreData, undefined);
  assert.equal(data.fullName, 'Zara Mansoor');
  assert.equal(data.regNo, 'CS-2026-042');
  assert.equal(PAYMENT_DATA_META_KEY in data, false);
  assert.equal(payment?.status, 'Refunded');
  assert.equal(payment?.amountPaid, 1500);
  assert.equal(payment?.paymentMethod, 'EasyPaisa');
  assert.equal(payment?.refundAmount, 1500);
  assert.equal(payment?.refundMethod, 'JazzCash');
  assert.equal(payment?.note, 'Returned from university travel grant');

  // Unpaid reset produces undefined meta so Firestore document removes payment cleanly
  assert.equal(encodePaymentMeta(resetRecordUnpaid()), undefined);
});

test('embedded Firestore form paymentConfig metadata round-trips cleanly from branding map', () => {
  const encodedCfg = encodePaymentConfigMeta({
    enabled: true,
    amount: 2500,
    currency: 'PKR',
    refundable: true,
    instructions: 'Pay to CR; refunded after university grant.',
  });
  assert.ok(encodedCfg);

  const decoded = extractPaymentConfigFromFormDoc(
    {
      universityName: 'UET Mardan',
      [PAYMENT_CONFIG_BRANDING_META_KEY]: encodedCfg,
    },
    undefined
  );
  assert.equal(decoded?.enabled, true);
  assert.equal(decoded?.amount, 2500);
  assert.equal(decoded?.currency, 'PKR');
  assert.equal(decoded?.refundable, true);
  assert.equal(decoded?.instructions, 'Pay to CR; refunded after university grant.');

  // Corrupted JSON never throws
  assert.equal(
    extractPaymentConfigFromFormDoc({ [PAYMENT_CONFIG_BRANDING_META_KEY]: '{bad json' }, undefined),
    undefined
  );
});

test('detectPaymentFromRecordData extracts amount, method, TID, and proof from custom form columns even when paymentConfig is disabled', () => {
  const form = {
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text' },
      { id: 'regNo', label: 'Reg No', type: 'text' },
      { id: 'whatsapp', label: 'WhatsApp Number', type: 'phone' },
      { id: 'f_fee', label: 'Event Fee Paid', type: 'text' },
      { id: 'f_tid', label: 'EasyPaisa TID', type: 'text' },
      { id: 'f_slip', label: 'Payment Slip', type: 'file' },
    ],
    paymentConfig: { enabled: false, amount: 0, currency: 'PKR', refundable: true },
  };

  const recPaid: FormRecord = {
    ...makeRecord('p1'),
    data: {
      fullName: 'Muhammad Uzair',
      regNo: '23mdbcs462',
      whatsapp: '03433885835',
      f_fee: 'Rs. 1,500 via EasyPaisa',
      f_tid: 'EP-99421',
      f_slip: 'data:image/png;base64,iVBORw0KGgo=',
    },
  };

  const det = detectPaymentFromRecordData(recPaid, form);
  assert.equal(det.detected, true);
  assert.equal(det.amount, 1500);
  assert.equal(det.currency, 'PKR');
  assert.equal(det.method, 'EasyPaisa');
  assert.equal(det.reference, 'EP-99421');
  assert.equal(det.hasProofAttachment, true);
  assert.equal(det.suggestedStatus, 'Paid');

  // Unpaid student must NOT falsely detect phone number or roll number as a payment!
  const recUnpaid: FormRecord = {
    ...makeRecord('p2'),
    data: {
      fullName: 'Sara Ali',
      regNo: '23mdbcs499',
      whatsapp: '03001234567',
      f_fee: 'Unpaid',
      f_tid: 'N/A',
      f_slip: '',
    },
  };
  const detUnpaid = detectPaymentFromRecordData(recUnpaid, form);
  assert.equal(detUnpaid.detected, false);
  assert.equal(detUnpaid.amount, 0);
  assert.equal(detUnpaid.suggestedStatus, 'Unpaid');

  // Form activity & fee inference work automatically
  assert.equal(hasAnyPaymentActivity([recPaid, recUnpaid], form.paymentConfig, form), true);
  assert.equal(inferSuggestedFeeAmount([recPaid, recUnpaid], form), 1500);

  // resolveQuickPayParams picks extracted amount/method/ref cleanly
  const quick = resolveQuickPayParams(recPaid, form, 0, 'Cash');
  assert.equal(quick.amountPaid, 1500);
  assert.equal(quick.method, 'EasyPaisa');
  assert.equal(quick.reference, 'EP-99421');
});

test('detectPaymentFromRecordData handles bare numeric payment columns and JazzCash/Bank Transfer strings without confusing phones or dates', () => {
  const form = {
    fields: [
      { id: 'fullName', label: 'Name', type: 'text' },
      { id: 'payCol', label: 'Payment', type: 'text' },
      { id: 'methodCol', label: 'Payment Channel', type: 'text' },
    ],
  };

  const rec: FormRecord = {
    ...makeRecord('p3'),
    data: {
      fullName: 'Hamza Khan',
      payCol: '2000',
      methodCol: 'JazzCash (TID: JC-77412)',
    },
  };

  const det = detectPaymentFromRecordData(rec, form);
  assert.equal(det.detected, true);
  assert.equal(det.amount, 2000);
  assert.equal(det.method, 'JazzCash');
  assert.equal(det.reference, 'JC-77412');

  // Phone-like 11-digit number inside a payment column should not be parsed as an amount
  const recPhoneOnly: FormRecord = {
    ...makeRecord('p4'),
    data: {
      fullName: 'Bilal',
      payCol: '03433885835',
    },
  };
  const detPhone = detectPaymentFromRecordData(recPhoneOnly, form);
  assert.equal(detPhone.amount, 0);
});

test('sanitizeDecimalInput preserves empty string and valid decimals without snapping to 0', () => {
  assert.equal(sanitizeDecimalInput(''), '');
  assert.equal(sanitizeDecimalInput('abc'), '');
  assert.equal(sanitizeDecimalInput('1500'), '1500');
  assert.equal(sanitizeDecimalInput('001500'), '1500');
  assert.equal(sanitizeDecimalInput('1250.5'), '1250.5');
  assert.equal(sanitizeDecimalInput('1250.559'), '1250.55');
  assert.equal(sanitizeDecimalInput('.75'), '0.75');
  assert.equal(sanitizeDecimalInput('PKR 2,400'), '2400');
});



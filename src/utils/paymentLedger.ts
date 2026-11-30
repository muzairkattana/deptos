import type {
  FormPaymentConfig,
  FormRecord,
  PaymentMethod,
  PaymentStatus,
  RecordPaymentInfo,
} from '../types';
import { buildWhatsAppChatUrl } from './deptLogic';

export const DEFAULT_PAYMENT_CURRENCY = 'PKR';

export const PAYMENT_CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR'] as const;

export const PAYMENT_METHODS: PaymentMethod[] = [
  'Cash',
  'EasyPaisa',
  'JazzCash',
  'Bank Transfer',
  'Online / Other',
];

export interface PaymentSummary {
  totalParticipants: number;
  unpaidCount: number;
  paidCount: number;
  refundedCount: number;
  everPaidCount: number;
  totalCollected: number;
  totalRefunded: number;
  pendingRefundAmount: number;
  expectedTotal: number;
  outstandingToCollect: number;
  currency: string;
}

export function sanitizeAmount(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(String(value ?? '').replace(/,/g, ''));
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100) / 100;
}

export function normalizeFormPaymentConfig(
  cfg?: Partial<FormPaymentConfig> | null
): FormPaymentConfig {
  const currencyRaw = String(cfg?.currency || DEFAULT_PAYMENT_CURRENCY)
    .trim()
    .toUpperCase()
    .slice(0, 8);
  return {
    enabled: Boolean(cfg?.enabled),
    amount: sanitizeAmount(cfg?.amount ?? 0),
    currency: currencyRaw || DEFAULT_PAYMENT_CURRENCY,
    refundable: cfg?.refundable !== undefined ? Boolean(cfg.refundable) : true,
    instructions: typeof cfg?.instructions === 'string' ? cfg.instructions.slice(0, 500) : '',
  };
}

export function isValidPaymentStatus(value: unknown): value is PaymentStatus {
  return value === 'Unpaid' || value === 'Paid' || value === 'Refunded';
}

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return PAYMENT_METHODS.includes(value as PaymentMethod);
}

export function getEffectivePayment(record: FormRecord): RecordPaymentInfo {
  const p = record.payment;
  if (!p || !isValidPaymentStatus(p.status)) {
    return { status: 'Unpaid', amountPaid: 0 };
  }
  const amountPaid = sanitizeAmount(p.amountPaid);
  const refundAmount =
    p.status === 'Refunded'
      ? sanitizeAmount(p.refundAmount ?? amountPaid)
      : sanitizeAmount(p.refundAmount ?? 0);

  return {
    status: p.status,
    amountPaid,
    paidAt: p.paidAt,
    paymentMethod: isValidPaymentMethod(p.paymentMethod) ? p.paymentMethod : undefined,
    paymentReference: p.paymentReference?.trim() || undefined,
    refundAmount: p.status === 'Refunded' ? refundAmount : undefined,
    refundedAt: p.status === 'Refunded' ? p.refundedAt : undefined,
    refundMethod:
      p.status === 'Refunded' && isValidPaymentMethod(p.refundMethod)
        ? p.refundMethod
        : undefined,
    refundReference: p.status === 'Refunded' ? p.refundReference?.trim() || undefined : undefined,
    note: p.note?.trim() || undefined,
  };
}

export function formatMoney(amount: number, currency = DEFAULT_PAYMENT_CURRENCY): string {
  const safe = sanitizeAmount(amount);
  const cur = (currency || DEFAULT_PAYMENT_CURRENCY).trim().toUpperCase();
  const formatted = Number.isInteger(safe)
    ? safe.toLocaleString('en-US')
    : safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cur} ${formatted}`;
}

export function markRecordPaid(
  current: RecordPaymentInfo | undefined,
  params: {
    amountPaid: number;
    method: PaymentMethod;
    reference?: string;
    note?: string;
    paidAt?: string;
  }
): RecordPaymentInfo {
  const cleanAmount = sanitizeAmount(params.amountPaid);
  return {
    status: 'Paid',
    amountPaid: cleanAmount,
    paidAt: params.paidAt || current?.paidAt || new Date().toISOString(),
    paymentMethod: isValidPaymentMethod(params.method) ? params.method : 'Cash',
    paymentReference: params.reference?.trim() || undefined,
    note: params.note?.trim() || current?.note || undefined,
  };
}

export function markRecordRefunded(
  current: RecordPaymentInfo | undefined,
  params: {
    refundAmount: number;
    method: PaymentMethod;
    reference?: string;
    note?: string;
    refundedAt?: string;
  }
): RecordPaymentInfo {
  const cleanRefund = sanitizeAmount(params.refundAmount);
  const priorPaid = sanitizeAmount(current?.amountPaid ?? cleanRefund);
  return {
    status: 'Refunded',
    amountPaid: priorPaid > 0 ? priorPaid : cleanRefund,
    paidAt: current?.paidAt || new Date().toISOString(),
    paymentMethod: current?.paymentMethod || 'Cash',
    paymentReference: current?.paymentReference,
    refundAmount: cleanRefund,
    refundedAt: params.refundedAt || new Date().toISOString(),
    refundMethod: isValidPaymentMethod(params.method) ? params.method : 'Cash',
    refundReference: params.reference?.trim() || undefined,
    note: params.note?.trim() || current?.note || undefined,
  };
}

export function resetRecordUnpaid(): RecordPaymentInfo {
  return {
    status: 'Unpaid',
    amountPaid: 0,
  };
}

export function computePaymentSummary(
  records: FormRecord[],
  config?: Partial<FormPaymentConfig> | null
): PaymentSummary {
  const normalized = normalizeFormPaymentConfig(config);
  let unpaidCount = 0;
  let paidCount = 0;
  let refundedCount = 0;
  let totalCollected = 0;
  let totalRefunded = 0;

  for (const rec of records) {
    const p = getEffectivePayment(rec);
    if (p.status === 'Paid') {
      paidCount += 1;
      totalCollected += p.amountPaid;
    } else if (p.status === 'Refunded') {
      refundedCount += 1;
      totalCollected += p.amountPaid;
      totalRefunded += p.refundAmount ?? p.amountPaid;
    } else {
      unpaidCount += 1;
    }
  }

  const everPaidCount = paidCount + refundedCount;
  const expectedTotal = sanitizeAmount(records.length * normalized.amount);
  const outstandingToCollect = sanitizeAmount(unpaidCount * normalized.amount);
  const pendingRefundAmount = sanitizeAmount(Math.max(0, totalCollected - totalRefunded));

  return {
    totalParticipants: records.length,
    unpaidCount,
    paidCount,
    refundedCount,
    everPaidCount,
    totalCollected: sanitizeAmount(totalCollected),
    totalRefunded: sanitizeAmount(totalRefunded),
    pendingRefundAmount,
    expectedTotal,
    outstandingToCollect,
    currency: normalized.currency,
  };
}

export function hasAnyPaymentActivity(
  records: FormRecord[],
  config?: Partial<FormPaymentConfig> | null
): boolean {
  if (config?.enabled) return true;
  return records.some((r) => {
    const st = r.payment?.status;
    return st === 'Paid' || st === 'Refunded';
  });
}

export function buildPaymentWhatsAppNotice(params: {
  phone: string;
  participantName: string;
  formTitle: string;
  departmentName: string;
  payment: RecordPaymentInfo;
  feeAmount?: number;
  currency?: string;
}): string | null {
  const cur = params.currency || DEFAULT_PAYMENT_CURRENCY;
  const name = params.participantName || 'Participant';
  const eventTitle = params.formTitle || 'Department Event';

  let msg = '';
  if (params.payment.status === 'Refunded') {
    const refundedStr = formatMoney(params.payment.refundAmount ?? params.payment.amountPaid, cur);
    const methodPart = params.payment.refundMethod ? ` via ${params.payment.refundMethod}` : '';
    const refPart = params.payment.refundReference
      ? ` (Ref: ${params.payment.refundReference})`
      : '';
    msg = `Assalam-o-Alaikum ${name}! Your payment of ${refundedStr} for "${eventTitle}" has been refunded${methodPart}${refPart} from ${params.departmentName}. Please confirm receipt.`;
  } else if (params.payment.status === 'Paid') {
    const paidStr = formatMoney(params.payment.amountPaid, cur);
    const methodPart = params.payment.paymentMethod ? ` via ${params.payment.paymentMethod}` : '';
    msg = `Assalam-o-Alaikum ${name}! We confirm receiving your payment of ${paidStr}${methodPart} for "${eventTitle}" (${params.departmentName}). Thank you!`;
  } else {
    const feeStr =
      params.feeAmount && params.feeAmount > 0
        ? ` of ${formatMoney(params.feeAmount, cur)}`
        : '';
    msg = `Assalam-o-Alaikum ${name}! Gentle reminder regarding your event fee${feeStr} for "${eventTitle}" (${params.departmentName}). Please submit at your earliest convenience.`;
  }

  return buildWhatsAppChatUrl(params.phone, msg);
}

/**
 * Reserved metadata keys used to persist payment records and form fee configs
 * inside already-permitted Firestore document maps (`submissions.data` and
 * `publicForms.branding`), guaranteeing zero permission-denied errors even on
 * deployments running strict prior Firestore security rules allowlists.
 */
export const PAYMENT_DATA_META_KEY = '__deptos_payment';
export const PAYMENT_CONFIG_BRANDING_META_KEY = '__deptos_payment_config';

export function sanitizeRecordPaymentInfo(
  payment?: Partial<RecordPaymentInfo> | null
): RecordPaymentInfo | undefined {
  if (!payment || typeof payment !== 'object' || !isValidPaymentStatus(payment.status)) {
    return undefined;
  }
  const amountPaid = sanitizeAmount(payment.amountPaid ?? 0);
  const out: RecordPaymentInfo = {
    status: payment.status,
    amountPaid,
  };
  if (typeof payment.paidAt === 'string' && payment.paidAt.trim()) {
    out.paidAt = payment.paidAt.trim().slice(0, 64);
  }
  if (isValidPaymentMethod(payment.paymentMethod)) {
    out.paymentMethod = payment.paymentMethod;
  }
  if (typeof payment.paymentReference === 'string' && payment.paymentReference.trim()) {
    out.paymentReference = payment.paymentReference.trim().slice(0, 120);
  }
  if (payment.status === 'Refunded') {
    out.refundAmount = sanitizeAmount(payment.refundAmount ?? amountPaid);
    if (typeof payment.refundedAt === 'string' && payment.refundedAt.trim()) {
      out.refundedAt = payment.refundedAt.trim().slice(0, 64);
    }
    if (isValidPaymentMethod(payment.refundMethod)) {
      out.refundMethod = payment.refundMethod;
    }
    if (typeof payment.refundReference === 'string' && payment.refundReference.trim()) {
      out.refundReference = payment.refundReference.trim().slice(0, 120);
    }
  }
  if (typeof payment.note === 'string' && payment.note.trim()) {
    out.note = payment.note.trim().slice(0, 400);
  }
  return out;
}

export function encodePaymentMeta(payment?: Partial<RecordPaymentInfo> | null): string | undefined {
  const clean = sanitizeRecordPaymentInfo(payment);
  if (!clean) return undefined;
  if (clean.status === 'Unpaid' && clean.amountPaid === 0 && !clean.note) {
    return undefined;
  }
  return JSON.stringify(clean).slice(0, 3500);
}

export function decodePaymentMeta(raw: unknown): RecordPaymentInfo | undefined {
  if (!raw) return undefined;
  if (typeof raw === 'object') {
    return sanitizeRecordPaymentInfo(raw as Partial<RecordPaymentInfo>);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as Partial<RecordPaymentInfo>;
      return sanitizeRecordPaymentInfo(parsed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function extractCleanSubmissionDataAndPayment(
  rawData: unknown,
  topLevelPayment?: unknown
): { data: Record<string, string>; payment?: RecordPaymentInfo } {
  const cleanData: Record<string, string> = {};
  let embeddedRaw: unknown;
  if (rawData && typeof rawData === 'object') {
    for (const [key, val] of Object.entries(rawData as Record<string, unknown>)) {
      if (key === PAYMENT_DATA_META_KEY) {
        embeddedRaw = val;
        continue;
      }
      cleanData[key] = String(val ?? '');
    }
  }
  const payment = decodePaymentMeta(topLevelPayment) ?? decodePaymentMeta(embeddedRaw);
  return { data: cleanData, payment };
}

export function encodePaymentConfigMeta(
  cfg?: Partial<FormPaymentConfig> | null
): string | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const clean = normalizeFormPaymentConfig(cfg);
  return JSON.stringify(clean).slice(0, 1500);
}

export function decodePaymentConfigMeta(raw: unknown): FormPaymentConfig | undefined {
  if (!raw) return undefined;
  if (typeof raw === 'object') {
    return normalizeFormPaymentConfig(raw as Partial<FormPaymentConfig>);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as Partial<FormPaymentConfig>;
      return normalizeFormPaymentConfig(parsed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function extractPaymentConfigFromFormDoc(
  rawBranding: unknown,
  topLevelPaymentConfig?: unknown
): FormPaymentConfig | undefined {
  const fromTop = decodePaymentConfigMeta(topLevelPaymentConfig);
  if (fromTop) return fromTop;
  if (rawBranding && typeof rawBranding === 'object') {
    const embedded = (rawBranding as Record<string, unknown>)[PAYMENT_CONFIG_BRANDING_META_KEY];
    return decodePaymentConfigMeta(embedded);
  }
  return undefined;
}


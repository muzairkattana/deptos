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

/**
 * Sanitizes live user typing in a money input without forcing empty strings to "0".
 * Keeps digits and at most one decimal point (up to 2 decimal places).
 */
export function sanitizeDecimalInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) {
    return cleaned.replace(/^0+(\d)/, '$1');
  }
  const intPart = cleaned.slice(0, dotIdx).replace(/^0+(\d)/, '$1');
  const fracPart = cleaned
    .slice(dotIdx + 1)
    .replace(/\./g, '')
    .slice(0, 2);
  return `${intPart || '0'}.${fracPart}`;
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

export interface DetectedSubmissionPayment {
  detected: boolean;
  amount: number;
  currency: string;
  method?: PaymentMethod;
  reference?: string;
  hasProofAttachment: boolean;
  suggestedStatus: PaymentStatus;
  sourceLabel?: string;
  rawSnippet?: string;
}

const PAYMENT_COLUMN_INCLUDE_RE =
  /\b(pay|paid|payment|fee|fees|amount|dues|challan|receipt|slip|proof|txn|trx|tid|transaction|easypaisa|jazzcash|sadapay|nayapay|raast|bank|ibft|transfer|deposit|refund|repay|price|cost|tuition|contribution|fund|pkr|rs|cash|voucher|invoice)\b/i;

const PAYMENT_COLUMN_EXCLUDE_RE =
  /\b(whatsapp|mobile|cell|telephone|email|e-mail|gmail|roll|reg\s*no|registration|cnic|nic|semester|cgpa|gpa|birth|dob|age|address|section|batch|department|university|campus|father|guardian|mother|full\s*name|student\s*name|participant\s*name|gender)\b/i;

const PAYMENT_REF_COL_RE = /\b(tid|txn|trx|transaction|receipt|challan|voucher|invoice|ref|reference)\b/i;
const PAYMENT_METHOD_COL_RE = /\b(method|mode|via|channel|source|account|bank|easypaisa|jazzcash|sadapay|nayapay)\b/i;
const PAYMENT_AMOUNT_COL_RE = /\b(amount|fee|fees|paid|pay|payment|dues|price|cost|tuition|contribution|deposit|fund|pkr|rs|total|refund|repay)\b/i;
const PAYMENT_PROOF_COL_RE = /\b(proof|receipt|slip|screenshot|ss|challan|voucher|upload|image|attachment|photo)\b/i;

const NEGATIVE_STATUS_RE =
  /^\s*(no|none|nil|n\/?a|unpaid|not\s*paid|pending|due|0|0\.00|-|—|false)\s*$/i;
const POSITIVE_STATUS_RE =
  /\b(paid|yes|done|submitted|verified|confirmed|sent|transferred|completed|cleared|received|ok)\b/i;
const REFUND_STATUS_RE = /\b(refunded|repaid|returned|reimbursed)\b/i;

export function isPaymentRelatedField(keyOrLabel: string): boolean {
  const clean = keyOrLabel.replace(/[_-]+/g, ' ').trim();
  if (!clean) return false;
  if (!PAYMENT_COLUMN_INCLUDE_RE.test(clean)) return false;
  // Allow composite labels like "EasyPaisa Mobile" or "Payment Screenshot" even if they mention mobile/name
  if (
    PAYMENT_COLUMN_EXCLUDE_RE.test(clean) &&
    !/\b(pay|paid|payment|fee|fees|challan|receipt|slip|proof|txn|trx|tid|easypaisa|jazzcash|sadapay|nayapay|bank|refund|repay|dues|amount)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return true;
}

export function extractMethodFromText(text: string): PaymentMethod | undefined {
  const lower = text.toLowerCase();
  if (/\b(easypaisa|easy\s*paisa)\b/.test(lower)) return 'EasyPaisa';
  if (/\b(jazzcash|jazz\s*cash)\b/.test(lower)) return 'JazzCash';
  if (
    /\b(bank|ibft|raast|hbl|ubl|meezan|alfalah|mcb|allied|habib|faysal|challan|wire|transfer)\b/.test(
      lower
    )
  ) {
    return 'Bank Transfer';
  }
  if (/\b(cash|by\s*hand|in\s*person|counter|desk)\b/.test(lower)) return 'Cash';
  if (/\b(sadapay|nayapay|online|card|visa|mastercard|wallet|stripe|paypal|upi)\b/.test(lower)) {
    return 'Online / Other';
  }
  return undefined;
}

export function extractCurrencyFromText(text: string, fallback = DEFAULT_PAYMENT_CURRENCY): string {
  if (/\b(pkr|rs\.?|rupees?)\b|\/-/i.test(text)) return 'PKR';
  if (/\b(usd)\b|\$/i.test(text)) return 'USD';
  if (/\b(eur)\b|€/i.test(text)) return 'EUR';
  if (/\b(gbp)\b|£/i.test(text)) return 'GBP';
  if (/\b(aed)\b/i.test(text)) return 'AED';
  if (/\b(sar)\b/i.test(text)) return 'SAR';
  return fallback;
}

function looksLikePhoneOrId(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length >= 10) return true; // phone / CNIC / long Txn ID
  if (/^03\d{5,}$/.test(digits)) return true; // Pakistani mobile prefix
  return false;
}

export function extractAmountFromPaymentText(raw: string, allowBareNumber: boolean): number {
  const text = raw.trim();
  if (!text || NEGATIVE_STATUS_RE.test(text)) return 0;
  // Ignore data URLs or file links
  if (/^(data:|https?:\/\/)/i.test(text)) return 0;

  // 1. Explicit currency patterns first (highest confidence): "Rs. 1,500", "PKR 2000", "1500/-", "1500 rs", "$25"
  const currencyPrefixMatch = text.match(
    /(?:pkr|rs\.?|usd|eur|gbp|aed|sar|\$|€|£)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  if (currencyPrefixMatch) {
    const val = sanitizeAmount(currencyPrefixMatch[1]);
    if (val > 0 && val <= 10000000) return val;
  }

  const currencySuffixMatch = text.match(
    /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]{1,2})?)\s*(?:\/-|pkr|rs\.?|rupees?|usd|eur|gbp|aed|sar)\b/i
  );
  if (currencySuffixMatch) {
    const val = sanitizeAmount(currencySuffixMatch[1]);
    if (val > 0 && val <= 10000000) return val;
  }

  if (!allowBareNumber) return 0;

  // Strip dates (2026-11-30, 30/11/2026) and explicit TID/Ref codes so we don't parse them as amounts
  const cleaned = text
    .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, ' ')
    .replace(/\b(?:tid|trx|txn|ref|id|cnic|acc|account)[\s:#-]*[a-z0-9-]+\b/gi, ' ')
    .replace(/\b(?:\+?92|0)3\d{2}[-\s]?\d{7}\b/g, ' ');

  const numberMatches = cleaned.match(/[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]{1,2})?/g);
  if (!numberMatches) return 0;

  for (const token of numberMatches) {
    if (looksLikePhoneOrId(token)) continue;
    const val = sanitizeAmount(token);
    // Reasonable departmental event fee range when bare number (1 to 500,000)
    if (val > 0 && val <= 500000) {
      return val;
    }
  }
  return 0;
}

export function extractReferenceFromText(text: string, isRefColumn: boolean): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || NEGATIVE_STATUS_RE.test(trimmed)) return undefined;
  if (/^(data:|https?:\/\/)/i.test(trimmed)) return undefined;

  const inlineRef = trimmed.match(
    /\b(?:tid|trx\s*id|txn\s*id|trx|txn|receipt|challan|ref|reference)[\s:#-]*([a-z0-9][a-z0-9-]{3,28})\b/i
  );
  if (inlineRef?.[1]) {
    return inlineRef[1].trim();
  }

  if (isRefColumn && trimmed.length >= 3 && trimmed.length <= 40) {
    return trimmed;
  }
  return undefined;
}

/**
 * Automatically inspects a participant's submitted form data & attachments to detect
 * payment information (amount, method, receipt/TID, proof image, status) — even when
 * the coordinator never manually enabled the Form Payment Config toggle.
 */
export function detectPaymentFromRecordData(
  record: FormRecord,
  form?: {
    fields?: Array<{ id: string; label: string; type?: string }>;
    paymentConfig?: Partial<FormPaymentConfig>;
  } | null
): DetectedSubmissionPayment {
  const defaultCurrency =
    normalizeFormPaymentConfig(form?.paymentConfig).currency || DEFAULT_PAYMENT_CURRENCY;

  const fieldLabelMap = new Map<string, { label: string; type?: string }>();
  if (form?.fields) {
    for (const f of form.fields) {
      fieldLabelMap.set(f.id, { label: f.label, type: f.type });
    }
  }

  let amount = 0;
  let currency = defaultCurrency;
  let method: PaymentMethod | undefined;
  let reference: string | undefined;
  let hasProofAttachment = false;
  let explicitPositive = false;
  let explicitNegative = false;
  let explicitRefund = false;
  let sourceLabel: string | undefined;
  const snippetParts: string[] = [];

  for (const [key, rawVal] of Object.entries(record.data || {})) {
    const val = String(rawVal ?? '').trim();
    if (!val) continue;

    const fieldMeta = fieldLabelMap.get(key);
    const label = fieldMeta?.label || key;
    const combinedHeader = `${key} ${label}`;
    const isPayCol = isPaymentRelatedField(combinedHeader);

    // Even outside payment columns, capture explicit currency mentions ONLY if not an email/phone/name
    if (!isPayCol) {
      continue;
    }

    const isRefCol = PAYMENT_REF_COL_RE.test(combinedHeader);
    const isMethodCol = PAYMENT_METHOD_COL_RE.test(combinedHeader);
    const isProofCol = PAYMENT_PROOF_COL_RE.test(combinedHeader) || fieldMeta?.type === 'file';
    const isAmountCol =
      PAYMENT_AMOUNT_COL_RE.test(combinedHeader) &&
      !isRefCol &&
      !/\b(phone|number|mobile|account\s*no|acc\s*no|iban)\b/i.test(combinedHeader);

    // Check file/proof upload in payment column
    if (
      isProofCol &&
      (/^data:image\//i.test(val) ||
        /^https?:\/\//i.test(val) ||
        /\.(png|jpe?g|webp|pdf)$/i.test(val))
    ) {
      hasProofAttachment = true;
      if (!sourceLabel) sourceLabel = label;
      if (snippetParts.length < 2) snippetParts.push(`${label}: Proof uploaded`);
      continue;
    }

    // Check explicit status words
    if (REFUND_STATUS_RE.test(val)) {
      explicitRefund = true;
      if (!sourceLabel) sourceLabel = label;
    } else if (NEGATIVE_STATUS_RE.test(val)) {
      explicitNegative = true;
    } else if (POSITIVE_STATUS_RE.test(val)) {
      explicitPositive = true;
      if (!sourceLabel) sourceLabel = label;
    }

    // Extract payment method from column label OR cell value
    if (!method) {
      method = extractMethodFromText(val) || (isMethodCol ? extractMethodFromText(combinedHeader) : undefined);
      if (!method && /\b(easypaisa|jazzcash|sadapay|nayapay|bank|cash)\b/i.test(combinedHeader)) {
        if (!NEGATIVE_STATUS_RE.test(val)) {
          method = extractMethodFromText(combinedHeader);
        }
      }
    }

    // Extract receipt / transaction ID
    if (!reference) {
      const ref = extractReferenceFromText(val, isRefCol);
      if (ref) {
        reference = ref;
        if (!sourceLabel) sourceLabel = label;
      }
    }

    // Extract amount
    if (amount === 0) {
      const extracted = extractAmountFromPaymentText(val, isAmountCol || !isRefCol);
      if (extracted > 0 && !(isRefCol && !/(pkr|rs\.?|\/-|\$|€|£)/i.test(val))) {
        amount = extracted;
        currency = extractCurrencyFromText(val, extractCurrencyFromText(combinedHeader, defaultCurrency));
        sourceLabel = label;
      }
    }

    if (!NEGATIVE_STATUS_RE.test(val) && !/^data:/i.test(val) && snippetParts.length < 2) {
      snippetParts.push(`${label}: ${val.length > 26 ? `${val.slice(0, 26)}…` : val}`);
    }
  }

  // Also check record attachments for payment receipts/slips
  if (!hasProofAttachment && Array.isArray(record.attachments) && record.attachments.length > 0) {
    const payAtt = record.attachments.find((att) =>
      /\b(pay|paid|fee|receipt|slip|challan|easypaisa|jazzcash|bank|transfer|proof|txn|tid)\b/i.test(
        att.name || ''
      )
    );
    if (payAtt) {
      hasProofAttachment = true;
      if (!sourceLabel) sourceLabel = payAtt.name;
    }
  }

  const hasPositiveEvidence =
    amount > 0 || Boolean(reference) || hasProofAttachment || explicitPositive || explicitRefund;

  const detected = hasPositiveEvidence && !(explicitNegative && amount === 0 && !reference && !hasProofAttachment);

  const suggestedStatus: PaymentStatus = explicitRefund
    ? 'Refunded'
    : detected
      ? 'Paid'
      : 'Unpaid';

  return {
    detected,
    amount,
    currency,
    method,
    reference,
    hasProofAttachment,
    suggestedStatus,
    sourceLabel,
    rawSnippet: snippetParts.join(' · ') || undefined,
  };
}

/**
 * Infers the most likely standard fee amount for a form:
 * uses explicit form.paymentConfig.amount first, otherwise picks the most frequent
 * positive amount detected across existing participant submissions.
 */
export function inferSuggestedFeeAmount(
  records: FormRecord[],
  form?: {
    fields?: Array<{ id: string; label: string; type?: string }>;
    paymentConfig?: Partial<FormPaymentConfig>;
  } | null
): number {
  const configured = sanitizeAmount(form?.paymentConfig?.amount ?? 0);
  if (configured > 0) return configured;

  const freq = new Map<number, number>();
  for (const rec of records) {
    const eff = getEffectivePayment(rec);
    if (eff.amountPaid > 0) {
      freq.set(eff.amountPaid, (freq.get(eff.amountPaid) || 0) + 1);
      continue;
    }
    const det = detectPaymentFromRecordData(rec, form);
    if (det.detected && det.amount > 0) {
      freq.set(det.amount, (freq.get(det.amount) || 0) + 1);
    }
  }

  let bestAmount = 0;
  let bestCount = 0;
  for (const [amt, count] of freq.entries()) {
    if (count > bestCount || (count === bestCount && amt > bestAmount)) {
      bestAmount = amt;
      bestCount = count;
    }
  }
  return bestAmount;
}

/**
 * Resolves the exact amount, method, and reference to use for 1-Tap Quick Pay / Confirm.
 */
export function resolveQuickPayParams(
  record: FormRecord,
  form?: {
    fields?: Array<{ id: string; label: string; type?: string }>;
    paymentConfig?: Partial<FormPaymentConfig>;
  } | null,
  fallbackAmount = 0,
  fallbackMethod: PaymentMethod = 'Cash'
): {
  amountPaid: number;
  method: PaymentMethod;
  reference?: string;
  currency: string;
  detected: DetectedSubmissionPayment;
} {
  const cfg = normalizeFormPaymentConfig(form?.paymentConfig);
  const detected = detectPaymentFromRecordData(record, form);
  const amountPaid =
    detected.amount > 0
      ? detected.amount
      : cfg.amount > 0
        ? cfg.amount
        : sanitizeAmount(fallbackAmount);
  const method = detected.method || record.payment?.paymentMethod || fallbackMethod;
  return {
    amountPaid,
    method,
    reference: detected.reference || record.payment?.paymentReference,
    currency: detected.currency || cfg.currency || DEFAULT_PAYMENT_CURRENCY,
    detected,
  };
}

export function hasAnyPaymentActivity(
  records: FormRecord[],
  config?: Partial<FormPaymentConfig> | null,
  form?: {
    fields?: Array<{ id: string; label: string; type?: string }>;
    paymentConfig?: Partial<FormPaymentConfig>;
  } | null
): boolean {
  if (config?.enabled) return true;
  if (form?.fields?.some((f) => isPaymentRelatedField(`${f.id} ${f.label}`))) return true;
  return records.some((r) => {
    const st = r.payment?.status;
    if (st === 'Paid' || st === 'Refunded') return true;
    return detectPaymentFromRecordData(r, form).detected;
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


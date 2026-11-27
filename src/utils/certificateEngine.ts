import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type {
  CertificateConfig,
  CertificateFieldKey,
  CertificateFieldLayout,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import { buildVerificationUrl, getRecordVerificationCode } from './deptLogic';
import { contrastRatio, hexToRgb, relativeLuminance, rgbToHex } from './brandingEngine';
import { saveOrShareBlob, saveOrShareDataUrl } from './mobileFileShare';

export const CERT_CANVAS_WIDTH = 1600;
export const CERT_CANVAS_HEIGHT = 1131; // Landscape A4 aspect ratio (1.414)
export const DEFAULT_CERT_PRIMARY_TEXT_COLOR = '#0F172A';

const ALLOWED_CERT_FIELD_KEYS = new Set<CertificateFieldKey>([
  'participantName',
  'regNo',
  'eventTitle',
  'dateIssued',
  'certificateId',
]);

/**
 * Creates default certificate overlay fields.
 * Clean Candidate-Name-Only mode by default: ONLY the candidate's name is enabled
 * in the certificate's primary text color, auto-centered and auto-sized to fit.
 * QR codes are intentionally excluded from certificates.
 */
export function createDefaultCertificateFields(
  primaryTextColor = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): CertificateFieldLayout[] {
  const ink = primaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;
  return [
    {
      key: 'participantName',
      label: 'Candidate Name',
      enabled: true,
      x: 50,
      y: 49.5,
      maxWidth: 74,
      fontSize: 68,
      fontFamily: 'Georgia, serif',
      fontWeight: '700',
      color: ink,
      align: 'center',
    },
    {
      key: 'regNo',
      label: 'Registration / Roll No',
      enabled: false,
      x: 50,
      y: 57.5,
      maxWidth: 48,
      fontSize: 26,
      fontFamily: '"JetBrains Mono", monospace',
      fontWeight: '600',
      color: ink,
      align: 'center',
    },
    {
      key: 'eventTitle',
      label: 'Event / Form Title',
      enabled: false,
      x: 50,
      y: 68.5,
      maxWidth: 76,
      fontSize: 32,
      fontFamily: '"Plus Jakarta Sans", sans-serif',
      fontWeight: '700',
      color: ink,
      align: 'center',
    },
    {
      key: 'dateIssued',
      label: 'Date Issued',
      enabled: false,
      x: 24,
      y: 83,
      maxWidth: 28,
      fontSize: 22,
      fontFamily: '"DM Sans", sans-serif',
      fontWeight: '600',
      color: ink,
      align: 'center',
    },
    {
      key: 'certificateId',
      label: 'Certificate ID',
      enabled: false,
      x: 76,
      y: 83,
      maxWidth: 32,
      fontSize: 20,
      fontFamily: '"JetBrains Mono", monospace',
      fontWeight: '600',
      color: ink,
      align: 'center',
    },
  ];
}

/**
 * Strips any legacy QR code field from persisted configs and guarantees
 * `participantName` exists with clean defaults.
 */
export function normalizeCertificateFields(
  fields: ReadonlyArray<Partial<CertificateFieldLayout> & { key?: string }> | undefined,
  primaryTextColor = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): CertificateFieldLayout[] {
  const defaults = createDefaultCertificateFields(primaryTextColor);
  if (!fields || fields.length === 0) {
    return defaults;
  }

  const sanitized: CertificateFieldLayout[] = [];
  for (const raw of fields) {
    if (!raw || typeof raw.key !== 'string') continue;
    if (!ALLOWED_CERT_FIELD_KEYS.has(raw.key as CertificateFieldKey)) continue;
    const base = defaults.find((d) => d.key === raw.key);
    if (!base) continue;
    sanitized.push({
      ...base,
      ...raw,
      key: base.key,
      label: base.key === 'participantName' ? 'Candidate Name' : raw.label || base.label,
      color: raw.color || primaryTextColor,
    });
  }

  // Ensure participantName is always present
  if (!sanitized.some((f) => f.key === 'participantName')) {
    sanitized.unshift(defaults[0]);
  }

  // Append any missing optional text fields (disabled)
  for (const d of defaults) {
    if (!sanitized.some((f) => f.key === d.key)) {
      sanitized.push(d);
    }
  }

  return sanitized;
}

export function normalizeCertificateConfig(
  config: CertificateConfig,
  primaryTextColor?: string
): CertificateConfig {
  const resolvedPrimaryColor =
    primaryTextColor || config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;
  const autoMatchTextColor = config.autoMatchTextColor !== false;
  const normalizedFields = normalizeCertificateFields(config.fields, resolvedPrimaryColor).map(
    (field) =>
      autoMatchTextColor && field.key === 'participantName'
        ? { ...field, color: resolvedPrimaryColor }
        : field
  );

  return {
    ...config,
    autoMatchTextColor,
    detectedPrimaryTextColor: resolvedPrimaryColor,
    fields: normalizedFields,
  };
}

/**
 * Produces a strict Candidate-Name-Only certificate configuration for blank uploaded
 * certificate templates: ONLY `participantName` is enabled and drawn, all other fields
 * (Reg No, Event Title, Date, Certificate ID) are forced OFF, and QR codes are never added.
 */
export function buildNameOnlyCertificateConfig(
  config: CertificateConfig,
  primaryTextColor?: string
): CertificateConfig {
  const normalized = normalizeCertificateConfig(config, primaryTextColor);
  return {
    ...normalized,
    fields: normalized.fields.map((field) => ({
      ...field,
      enabled: field.key === 'participantName',
    })),
  };
}

/**
 * Produces a filesystem-safe, deduplicated filename base for bulk certificate exports.
 */
export function sanitizeCertificateFileName(
  participantName: string,
  index: number,
  usedNames?: Set<string>
): string {
  const rawSlug = (participantName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42);
  const baseSlug = rawSlug || `participant_${index + 1}`;
  if (!usedNames) {
    return `${baseSlug}_certificate`;
  }
  let candidate = `${baseSlug}_certificate`;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${baseSlug}_${suffix}_certificate`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

export function createDefaultCertificateConfig(
  form: DeptForm,
  settings: DeptSettings
): CertificateConfig {
  const nameField =
    form.fields.find((f) => /name/i.test(f.label) || /name/i.test(f.id)) || form.fields[0];
  const regField = form.fields.find(
    (f) => /reg|roll|id/i.test(f.label) || /reg|roll|id/i.test(f.id)
  );
  const emailField = form.fields.find(
    (f) => f.type === 'email' || /email/i.test(f.label) || /email/i.test(f.id)
  );

  const primaryInk = DEFAULT_CERT_PRIMARY_TEXT_COLOR;

  return {
    enabled: false,
    autoSendOnSubmit: false,
    templateDataUrl: '',
    autoMatchTextColor: true,
    detectedPrimaryTextColor: primaryInk,
    nameFieldId: nameField?.id || 'fullName',
    regFieldId: regField?.id || 'regNo',
    emailFieldId: emailField?.id || 'email',
    emailSubject: `Your Official Certificate — ${form.title} (${settings.departmentName})`,
    emailBody: `Congratulations {{Participant Name}}!\n\nThank you for participating in ${form.title}. Your personalized certificate is attached to this email as both high-resolution PDF and PNG.\n\nWarm regards,\n${settings.adminName}\n${settings.departmentName}, ${settings.universityName}`,
    fields: createDefaultCertificateFields(primaryInk),
  };
}

/**
 * Pure pixel analyzer that extracts the certificate template's primary text ink color.
 * Estimates the certificate paper background from the most common light/canvas tone,
 * then finds the dominant high-contrast ink color used for headings/typography across
 * the interior text region (ignoring paper background and faint borders).
 */
export function extractPrimaryInkColorFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  fallbackHex = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): string {
  const totalPixels = Math.floor(rgbaData.length / 4);
  if (totalPixels === 0) return fallbackHex;

  // Step 1: Estimate dominant paper/background tone (most frequent opaque bucket)
  const bgBuckets = new Map<string, { count: number; rSum: number; gSum: number; bSum: number }>();
  for (let i = 0; i < rgbaData.length; i += 4) {
    const a = rgbaData[i + 3];
    if (a < 180) continue;
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];
    const key = `${Math.floor(r / 16)}-${Math.floor(g / 16)}-${Math.floor(b / 16)}`;
    const existing = bgBuckets.get(key);
    if (existing) {
      existing.count += 1;
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
    } else {
      bgBuckets.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
    }
  }

  let bgBest: { count: number; rSum: number; gSum: number; bSum: number } | null = null;
  for (const bucket of bgBuckets.values()) {
    if (!bgBest || bucket.count > bgBest.count) bgBest = bucket;
  }

  const bgRgb: [number, number, number] = bgBest
    ? [
        Math.round(bgBest.rSum / bgBest.count),
        Math.round(bgBest.gSum / bgBest.count),
        Math.round(bgBest.bSum / bgBest.count),
      ]
    : [255, 255, 255];

  const bgIsLight = relativeLuminance(bgRgb[0], bgRgb[1], bgRgb[2]) >= 0.45;

  // Step 2: Cluster candidate ink pixels that have clear typographic contrast against the certificate background
  const inkBuckets = new Map<string, { weight: number; rSum: number; gSum: number; bSum: number }>();

  for (let i = 0; i < rgbaData.length; i += 4) {
    const a = rgbaData[i + 3];
    if (a < 200) continue;
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];

    const ratio = contrastRatio([r, g, b], bgRgb);
    if (ratio < 4.2) continue;

    const lum = relativeLuminance(r, g, b);
    // On light certificates, primary text ink is dark (lum <= 0.35); on dark certificates, text ink is light (lum >= 0.55)
    if (bgIsLight && lum > 0.35) continue;
    if (!bgIsLight && lum < 0.55) continue;

    const key = `${Math.floor(r / 20)}-${Math.floor(g / 20)}-${Math.floor(b / 20)}`;
    // Slightly prioritize crisp high-contrast ink tones typical of certificate typography
    const weight = 1 + Math.min(2, (ratio - 4.0) * 0.25);
    const existing = inkBuckets.get(key);
    if (existing) {
      existing.weight += weight;
      existing.rSum += r * weight;
      existing.gSum += g * weight;
      existing.bSum += b * weight;
    } else {
      inkBuckets.set(key, {
        weight,
        rSum: r * weight,
        gSum: g * weight,
        bSum: b * weight,
      });
    }
  }

  let bestInk: { weight: number; rSum: number; gSum: number; bSum: number } | null = null;
  for (const bucket of inkBuckets.values()) {
    if (!bestInk || bucket.weight > bestInk.weight) {
      bestInk = bucket;
    }
  }

  if (!bestInk || bestInk.weight <= 0) {
    return bgIsLight ? fallbackHex : '#F8FAFC';
  }

  return rgbToHex(
    bestInk.rSum / bestInk.weight,
    bestInk.gSum / bestInk.weight,
    bestInk.bSum / bestInk.weight
  );
}

/**
 * Inspects an uploaded certificate image (focusing on the central text area to avoid decorative borders)
 * and extracts its primary text ink color so candidate names blend seamlessly with the certificate design.
 */
export function extractCertificatePrimaryTextColor(
  imageSrc: string,
  fallbackHex = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): Promise<string> {
  return new Promise((resolve) => {
    if (!imageSrc || typeof document === 'undefined') {
      resolve(fallbackHex);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const sampleW = 160;
        const sampleH = 113;
        const canvas = document.createElement('canvas');
        canvas.width = sampleW;
        canvas.height = sampleH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(fallbackHex);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, sampleW, sampleH);
        ctx.drawImage(img, 0, 0, sampleW, sampleH);

        // Sample the interior 76% x 72% region so decorative corner borders don't bias text color detection
        const sx = Math.round(sampleW * 0.12);
        const sy = Math.round(sampleH * 0.14);
        const sw = Math.round(sampleW * 0.76);
        const sh = Math.round(sampleH * 0.72);
        const data = ctx.getImageData(sx, sy, sw, sh).data;
        resolve(extractPrimaryInkColorFromPixels(data, fallbackHex));
      } catch {
        resolve(fallbackHex);
      }
    };
    img.onerror = () => resolve(fallbackHex);
    img.src = imageSrc;
  });
}

/**
 * Pure Auto-Fit Text Sizing Algorithm.
 * Guarantees that any candidate name (from "Ali" to "Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi")
 * fits strictly inside maxWidthPx without clipping, wrapping overflow, or distortion.
 */
export function fitTextFontSize(
  text: string,
  maxWidthPx: number,
  baseFontSize: number,
  minFontSize: number,
  measureWidth: (fontSize: number) => number
): number {
  if (!text.trim() || maxWidthPx <= 0) return Math.max(minFontSize, baseFontSize);
  const baseMeasured = measureWidth(baseFontSize);
  if (baseMeasured <= maxWidthPx) {
    return baseFontSize;
  }

  // Binary search for the largest integer font size that fits cleanly inside maxWidthPx
  let low = minFontSize;
  let high = baseFontSize;
  let best = minFontSize;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const w = measureWidth(mid);
    if (w <= maxWidthPx) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return Math.max(minFontSize, best);
}

/**
 * Generates a deterministic Certificate ID for a participant record.
 */
export function getCertificateId(
  record: Pick<FormRecord, 'id' | 'formId' | 'certificateId'>,
  refPrefix: string
): string {
  if (record.certificateId?.trim()) return record.certificateId.trim();
  const baseCode = getRecordVerificationCode(record, refPrefix);
  return `CERT-${baseCode}`;
}

function loadImg(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Draws a crisp built-in ceremonial certificate template when the organization
 * hasn't uploaded a custom PNG/JPG artwork yet.
 */
async function drawBuiltInCertificateBackground(
  ctx: CanvasRenderingContext2D,
  settings: DeptSettings,
  formTitle: string,
  hasEventTitleOverlay: boolean
): Promise<void> {
  const w = CERT_CANVAS_WIDTH;
  const h = CERT_CANVAS_HEIGHT;
  const accent = settings.accentColor || '#2563EB';
  const primaryInk = DEFAULT_CERT_PRIMARY_TEXT_COLOR;
  const [r, g, b] = hexToRgb(accent);

  // Clean crisp paper base
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Subtle parchment-cool radial wash
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.25, 80, w * 0.5, h * 0.5, w * 0.72);
  grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.045)`);
  grad.addColorStop(1, 'rgba(248, 250, 252, 0.55)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Outer ornamental frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 10;
  ctx.strokeRect(42, 42, w - 84, h - 84);

  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.32)`;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(62, 62, w - 124, h - 124);

  // Top center emblem + Organization & Department titles
  const logoImg = await loadImg(settings.logoDataUrl);
  if (logoImg) {
    const logoSize = 108;
    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, 146, logoSize / 2 + 6, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.35)`;
    ctx.stroke();
    ctx.clip();
    ctx.drawImage(logoImg, w / 2 - logoSize / 2, 146 - logoSize / 2, logoSize, logoSize);
    ctx.restore();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = accent;
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText((settings.universityName || 'ORGANIZATION').toUpperCase(), w / 2, 236);

  ctx.fillStyle = '#334155';
  ctx.font = '600 18px "DM Sans", sans-serif';
  ctx.fillText(settings.departmentName || '', w / 2, 268);

  ctx.fillStyle = primaryInk;
  ctx.font = '700 54px Georgia, serif';
  ctx.fillText('CERTIFICATE OF PARTICIPATION', w / 2, 346);

  ctx.fillStyle = '#475569';
  ctx.font = '600 20px "DM Sans", sans-serif';
  ctx.fillText('THIS CERTIFICATE IS PROUDLY PRESENTED TO', w / 2, 416);

  // Elegant horizontal accent rule below candidate name
  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.42)`;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(w * 0.22, 622);
  ctx.lineTo(w * 0.78, 622);
  ctx.stroke();

  ctx.fillStyle = '#475569';
  ctx.font = '500 21px "DM Sans", sans-serif';
  ctx.fillText('FOR ACTIVE ENGAGEMENT AND CONTRIBUTION IN', w / 2, 684);

  if (!hasEventTitleOverlay && formTitle.trim()) {
    const fittedEventSize = fitTextFontSize(formTitle.trim(), w * 0.74, 34, 20, (sz) => {
      ctx.font = `700 ${sz}px "Plus Jakarta Sans", sans-serif`;
      return ctx.measureText(formTitle.trim()).width;
    });
    ctx.fillStyle = primaryInk;
    ctx.font = `700 ${fittedEventSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(formTitle.trim(), w / 2, 744);
  }

  // Footer signature lines (Coordinator + Approver + Optional Official Stamp/Signature images)
  const sigY = 992;
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(210, sigY);
  ctx.lineTo(540, sigY);
  ctx.moveTo(w - 540, sigY);
  ctx.lineTo(w - 210, sigY);
  ctx.stroke();

  if (settings.authorizedSignatureDataUrl) {
    const sigImg = await loadImg(settings.authorizedSignatureDataUrl);
    if (sigImg) {
      ctx.drawImage(sigImg, w - 455, sigY - 84, 170, 74);
    }
  }
  if (settings.officialStampDataUrl) {
    const stampImg = await loadImg(settings.officialStampDataUrl);
    if (stampImg) {
      ctx.save();
      ctx.globalAlpha = 0.86;
      ctx.drawImage(stampImg, w / 2 - 58, sigY - 90, 116, 116);
      ctx.restore();
    }
  }

  ctx.fillStyle = primaryInk;
  ctx.font = '700 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(settings.adminName || 'Coordinator', 375, sigY + 28);
  ctx.fillText(settings.hodName || 'Authorized Approver', w - 375, sigY + 28);

  ctx.fillStyle = '#475569';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText(settings.adminTitle || 'Program Coordinator', 375, sigY + 54);
  ctx.fillText(settings.hodTitle || 'Head of Department', w - 375, sigY + 54);
}

export interface RenderCertificateInput {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  config: CertificateConfig;
  origin?: string;
  showBoundingGuides?: boolean;
  overrideValues?: Partial<
    Record<'participantName' | 'regNo' | 'eventTitle' | 'dateIssued' | 'certificateId', string>
  >;
}

export interface RenderedCertificateBundle {
  pngDataUrl: string;
  pdfBase64: string;
  pdfDoc: jsPDF;
  certificateId: string;
  verificationUrl: string;
  fileNameBase: string;
}

/**
 * Renders a high-resolution personalized Certificate onto an HTML5 Canvas using
 * the Smart Auto-Adjust Name Fitting Engine (ctx.measureText) matched to the
 * certificate's primary text ink color. Never adds a QR code.
 */
export async function renderCertificateToCanvas(
  canvas: HTMLCanvasElement,
  input: RenderCertificateInput
): Promise<{
  certificateId: string;
  verificationUrl: string;
  fittedFontSizes: Record<string, number>;
  appliedPrimaryTextColor: string;
}> {
  const { form, record, settings, config, origin, showBoundingGuides, overrideValues } = input;
  canvas.width = CERT_CANVAS_WIDTH;
  canvas.height = CERT_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  let resolvedPrimaryColor =
    config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;

  const normalizedPre = normalizeCertificateConfig(config, resolvedPrimaryColor);
  const hasEventTitleOverlay = normalizedPre.fields.some(
    (f) => f.key === 'eventTitle' && f.enabled
  );

  // 1. Background (Custom Uploaded Artwork or Built-in Ceremonial Diploma)
  if (config.templateDataUrl) {
    const bgImg = await loadImg(config.templateDataUrl);
    if (bgImg) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, CERT_CANVAS_WIDTH, CERT_CANVAS_HEIGHT);
      ctx.drawImage(bgImg, 0, 0, CERT_CANVAS_WIDTH, CERT_CANVAS_HEIGHT);

      // If autoMatchTextColor is enabled and no detected color was cached yet, sample it directly
      if (config.autoMatchTextColor !== false && !config.detectedPrimaryTextColor) {
        resolvedPrimaryColor = await extractCertificatePrimaryTextColor(
          config.templateDataUrl,
          DEFAULT_CERT_PRIMARY_TEXT_COLOR
        );
      }
    } else {
      resolvedPrimaryColor = DEFAULT_CERT_PRIMARY_TEXT_COLOR;
      await drawBuiltInCertificateBackground(ctx, settings, form.title, hasEventTitleOverlay);
    }
  } else {
    resolvedPrimaryColor = DEFAULT_CERT_PRIMARY_TEXT_COLOR;
    await drawBuiltInCertificateBackground(ctx, settings, form.title, hasEventTitleOverlay);
  }

  const normalizedConfig = normalizeCertificateConfig(config, resolvedPrimaryColor);

  const certificateId =
    overrideValues?.certificateId || getCertificateId(record, settings.refPrefix);
  const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);

  const participantName =
    overrideValues?.participantName ||
    record.data[normalizedConfig.nameFieldId] ||
    record.data.fullName ||
    Object.values(record.data)[0] ||
    'Candidate Name';

  const regNo =
    overrideValues?.regNo ||
    (normalizedConfig.regFieldId ? record.data[normalizedConfig.regFieldId] : '') ||
    record.data.regNo ||
    '';

  const eventTitle = overrideValues?.eventTitle || form.title;
  const dateIssued =
    overrideValues?.dateIssued ||
    new Date().toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

  const valueMap: Record<CertificateFieldKey, string> = {
    participantName,
    regNo,
    eventTitle,
    dateIssued: `Issued: ${dateIssued}`,
    certificateId: `ID: ${certificateId}`,
  };

  const fittedFontSizes: Record<string, number> = {};

  for (const field of normalizedConfig.fields) {
    if (!field.enabled) continue;
    const xPx = (field.x / 100) * CERT_CANVAS_WIDTH;
    const yPx = (field.y / 100) * CERT_CANVAS_HEIGHT;
    const maxWidthPx = (field.maxWidth / 100) * CERT_CANVAS_WIDTH;

    const text = (valueMap[field.key] || '').trim();
    if (!text) continue;

    // Smart Auto-Adjust Text Fitting via ctx.measureText()
    const minSize = field.key === 'participantName' ? 18 : 14;
    const fittedSize = fitTextFontSize(text, maxWidthPx, field.fontSize, minSize, (size) => {
      ctx.font = `${field.fontWeight} ${size}px ${field.fontFamily}`;
      return ctx.measureText(text).width;
    });
    fittedFontSizes[field.key] = fittedSize;

    // Optional Designer Bounding Box Guide
    if (showBoundingGuides) {
      ctx.save();
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.45)';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      const boxH = fittedSize * 1.45;
      const boxX =
        field.align === 'left'
          ? xPx
          : field.align === 'right'
            ? xPx - maxWidthPx
            : xPx - maxWidthPx / 2;
      ctx.strokeRect(boxX, yPx - boxH / 2, maxWidthPx, boxH);
      ctx.restore();
    }

    const fillInk =
      normalizedConfig.autoMatchTextColor !== false && field.key === 'participantName'
        ? resolvedPrimaryColor
        : field.color || resolvedPrimaryColor;

    ctx.save();
    ctx.font = `${field.fontWeight} ${fittedSize}px ${field.fontFamily}`;
    ctx.fillStyle = fillInk;
    ctx.textAlign = field.align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, xPx, yPx);
    ctx.restore();
  }

  return {
    certificateId,
    verificationUrl,
    fittedFontSizes,
    appliedPrimaryTextColor: resolvedPrimaryColor,
  };
}

/**
 * Generates high-resolution PNG + A4 Landscape PDF certificate assets for download or email dispatch.
 */
export async function generateCertificateBundle(
  input: RenderCertificateInput
): Promise<RenderedCertificateBundle> {
  const canvas = document.createElement('canvas');
  const { certificateId, verificationUrl } = await renderCertificateToCanvas(canvas, {
    ...input,
    showBoundingGuides: false,
  });

  const pngDataUrl = canvas.toDataURL('image/png', 1.0);
  const pdfDoc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });
  const pageW = pdfDoc.internal.pageSize.getWidth();
  const pageH = pdfDoc.internal.pageSize.getHeight();
  pdfDoc.addImage(pngDataUrl, 'PNG', 0, 0, pageW, pageH, undefined, 'FAST');

  const dataUri = pdfDoc.output('datauristring');
  const pdfBase64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;

  const participantName =
    input.record.data[input.config.nameFieldId] ||
    input.record.data.fullName ||
    Object.values(input.record.data)[0] ||
    'candidate';

  const slug = participantName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

  return {
    pngDataUrl,
    pdfBase64,
    pdfDoc,
    certificateId,
    verificationUrl,
    fileNameBase: `${slug || 'candidate'}_certificate`,
  };
}

export async function downloadCertificatePng(input: RenderCertificateInput): Promise<string> {
  const bundle = await generateCertificateBundle(input);
  const fileName = `${bundle.fileNameBase}.png`;
  await saveOrShareDataUrl(bundle.pngDataUrl, fileName, 'Official Certificate (PNG)');
  return fileName;
}

export async function downloadCertificatePdf(input: RenderCertificateInput): Promise<string> {
  const bundle = await generateCertificateBundle(input);
  const fileName = `${bundle.fileNameBase}.pdf`;
  const blob = bundle.pdfDoc.output('blob');
  await saveOrShareBlob(blob, fileName, 'Official Certificate (PDF)');
  return fileName;
}

export interface BulkCertificateExportInput {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  config: CertificateConfig;
  origin?: string;
  /** When true (default), strictly places ONLY the candidate's name on the certificate template. */
  nameOnly?: boolean;
  onProgress?: (completed: number, total: number, currentName: string) => void;
}

function resolveParticipantNameForRecord(
  record: FormRecord,
  config: CertificateConfig,
  index: number
): string {
  return (
    record.data[config.nameFieldId] ||
    record.data.fullName ||
    Object.values(record.data)[0] ||
    `Participant ${index + 1}`
  ).trim();
}

function slugifyFormTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36) || 'certificates'
  );
}

/**
 * Generates ONE combined landscape A4 PDF containing personalized certificates
 * for ALL provided participants at once. Defaults to strict Name-Only mode so only
 * the candidate's name (auto-sized & matched to the certificate ink) is placed in the blank.
 */
export async function downloadAllCertificatesPdf(
  input: BulkCertificateExportInput
): Promise<{ fileName: string; count: number }> {
  const { form, records, settings, config, origin, nameOnly = true, onProgress } = input;
  if (records.length === 0) {
    throw new Error('No participant records available to generate certificates.');
  }

  let effectiveConfig = nameOnly
    ? buildNameOnlyCertificateConfig(config)
    : normalizeCertificateConfig(config);

  if (
    effectiveConfig.templateDataUrl &&
    effectiveConfig.autoMatchTextColor !== false &&
    !effectiveConfig.detectedPrimaryTextColor
  ) {
    const detected = await extractCertificatePrimaryTextColor(
      effectiveConfig.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
    effectiveConfig = nameOnly
      ? buildNameOnlyCertificateConfig(effectiveConfig, detected)
      : normalizeCertificateConfig(effectiveConfig, detected);
  }

  const canvas = document.createElement('canvas');
  const pdfDoc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });
  const pageW = pdfDoc.internal.pageSize.getWidth();
  const pageH = pdfDoc.internal.pageSize.getHeight();

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const participantName = resolveParticipantNameForRecord(record, effectiveConfig, i);
    onProgress?.(i, records.length, participantName);

    await renderCertificateToCanvas(canvas, {
      form,
      record,
      settings,
      config: effectiveConfig,
      origin,
      showBoundingGuides: false,
    });

    if (i > 0) {
      pdfDoc.addPage('a4', 'landscape');
    }
    const imgData = canvas.toDataURL('image/jpeg', 0.94);
    pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
    onProgress?.(i + 1, records.length, participantName);
    // Yield briefly so progress UI stays responsive on large batches
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const fileName = `${slugifyFormTitle(form.title)}_all_${records.length}_certificates.pdf`;
  const blob = pdfDoc.output('blob');
  await saveOrShareBlob(blob, fileName, `${form.title} — All Certificates (PDF)`);
  return { fileName, count: records.length };
}

/**
 * Generates individual high-resolution PNG certificates for ALL provided participants
 * at once and downloads them bundled in a single ZIP archive.
 */
export async function downloadAllCertificatesZip(
  input: BulkCertificateExportInput
): Promise<{ fileName: string; count: number }> {
  const { form, records, settings, config, origin, nameOnly = true, onProgress } = input;
  if (records.length === 0) {
    throw new Error('No participant records available to generate certificates.');
  }

  let effectiveConfig = nameOnly
    ? buildNameOnlyCertificateConfig(config)
    : normalizeCertificateConfig(config);

  if (
    effectiveConfig.templateDataUrl &&
    effectiveConfig.autoMatchTextColor !== false &&
    !effectiveConfig.detectedPrimaryTextColor
  ) {
    const detected = await extractCertificatePrimaryTextColor(
      effectiveConfig.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
    effectiveConfig = nameOnly
      ? buildNameOnlyCertificateConfig(effectiveConfig, detected)
      : normalizeCertificateConfig(effectiveConfig, detected);
  }

  const canvas = document.createElement('canvas');
  const zip = new JSZip();
  const usedNames = new Set<string>();

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const participantName = resolveParticipantNameForRecord(record, effectiveConfig, i);
    onProgress?.(i, records.length, participantName);

    await renderCertificateToCanvas(canvas, {
      form,
      record,
      settings,
      config: effectiveConfig,
      origin,
      showBoundingGuides: false,
    });

    const pngDataUrl = canvas.toDataURL('image/png', 1.0);
    const base64 = pngDataUrl.includes(',') ? pngDataUrl.split(',')[1] : pngDataUrl;
    const baseFileName = sanitizeCertificateFileName(participantName, i, usedNames);
    zip.file(`${baseFileName}.png`, base64, { base64: true });

    onProgress?.(i + 1, records.length, participantName);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const fileName = `${slugifyFormTitle(form.title)}_all_${records.length}_certificates.zip`;
  await saveOrShareBlob(zipBlob, fileName, `${form.title} — All Certificates (ZIP)`);
  return { fileName, count: records.length };
}

export type BatchCertificateScope = 'all' | 'selected' | 'verified';
export type BatchCertificateStyleMode = 'nameOnly' | 'configured' | 'custom';

export interface BatchCertificatePlanEntry {
  record: FormRecord;
  participantName: string;
  pdfFileName: string;
}

export interface BatchCertificateExportPlan {
  targetRecords: FormRecord[];
  entries: BatchCertificatePlanEntry[];
  archiveFileName: string;
  effectiveConfig: CertificateConfig;
}

/**
 * Pure helper that builds the CertificateConfig for a batch export mode:
 * - 'nameOnly': strictly candidate name only (for blank templates)
 * - 'configured': preserves the form's Certificate Studio enabled fields
 * - 'custom': enables only the explicitly selected field keys (always keeping at least participantName if empty)
 */
export function buildBatchCertificateConfig(
  config: CertificateConfig,
  styleMode: BatchCertificateStyleMode,
  customFieldKeys?: ReadonlyArray<CertificateFieldKey>,
  primaryTextColor?: string
): CertificateConfig {
  if (styleMode === 'nameOnly') {
    return buildNameOnlyCertificateConfig(config, primaryTextColor);
  }
  const normalized = normalizeCertificateConfig(config, primaryTextColor);
  if (styleMode === 'configured') {
    return normalized;
  }
  const allowed = new Set<CertificateFieldKey>(
    customFieldKeys && customFieldKeys.length > 0 ? customFieldKeys : ['participantName']
  );
  return {
    ...normalized,
    fields: normalized.fields.map((field) => ({
      ...field,
      enabled: allowed.has(field.key),
    })),
  };
}

/**
 * Pure deterministic planner for Batch Certificate PDF ZIP export.
 * Filters participant records for a specific form according to scope/selection,
 * assigns deduplicated `.pdf` filenames, and resolves the ZIP archive name.
 */
export function resolveBatchCertificateExportPlan(params: {
  form: DeptForm;
  records: ReadonlyArray<FormRecord>;
  settings: DeptSettings;
  scope?: BatchCertificateScope;
  selectedRecordIds?: ReadonlyArray<string>;
  styleMode?: BatchCertificateStyleMode;
  customFieldKeys?: ReadonlyArray<CertificateFieldKey>;
}): BatchCertificateExportPlan {
  const {
    form,
    records,
    settings,
    scope = 'all',
    selectedRecordIds = [],
    styleMode = 'nameOnly',
    customFieldKeys,
  } = params;

  const baseConfig =
    form.certificateConfig || createDefaultCertificateConfig(form, settings);
  const effectiveConfig = buildBatchCertificateConfig(
    baseConfig,
    styleMode,
    customFieldKeys
  );

  const formOnlyRecords = records.filter((r) => r.formId === form.id);
  const selectedSet = new Set(selectedRecordIds);

  let targetRecords: FormRecord[];
  if (scope === 'selected') {
    targetRecords = formOnlyRecords.filter((r) => selectedSet.has(r.id));
  } else if (scope === 'verified') {
    targetRecords = formOnlyRecords.filter((r) => r.status === 'Verified');
  } else {
    targetRecords = formOnlyRecords;
  }

  const usedNames = new Set<string>();
  const entries: BatchCertificatePlanEntry[] = targetRecords.map((record, idx) => {
    const participantName = resolveParticipantNameForRecord(record, effectiveConfig, idx);
    const baseFileName = sanitizeCertificateFileName(participantName, idx, usedNames);
    return {
      record,
      participantName,
      pdfFileName: `${baseFileName}.pdf`,
    };
  });

  const archiveFileName = `${slugifyFormTitle(form.title)}_batch_${entries.length}_certificates_pdf.zip`;

  return {
    targetRecords,
    entries,
    archiveFileName,
    effectiveConfig,
  };
}

/**
 * Pure packager that bundles individual certificate PDF byte arrays into a single ZIP archive.
 */
export async function packageCertificatePdfsToZip(
  items: ReadonlyArray<{ fileName: string; pdfBytes: Uint8Array | ArrayBuffer }>
): Promise<JSZip> {
  if (items.length === 0) {
    throw new Error('No certificate PDFs provided to package into a ZIP archive.');
  }
  const zip = new JSZip();
  for (const item of items) {
    const safeName = item.fileName.endsWith('.pdf') ? item.fileName : `${item.fileName}.pdf`;
    zip.file(safeName, item.pdfBytes, { binary: true });
  }
  return zip;
}

export interface BatchCertificatePdfZipInput {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  config?: CertificateConfig;
  styleMode?: BatchCertificateStyleMode;
  customFieldKeys?: ReadonlyArray<CertificateFieldKey>;
  origin?: string;
  onProgress?: (completed: number, total: number, currentName: string) => void;
}

/**
 * Generates an individual A4 Landscape PDF certificate for each provided participant
 * using the existing certificate generation engine (`renderCertificateToCanvas` + `jsPDF`)
 * and downloads them bundled in a single `.zip` file.
 */
export async function downloadBatchCertificatesPdfZip(
  input: BatchCertificatePdfZipInput
): Promise<{ fileName: string; count: number; pdfFileNames: string[] }> {
  const {
    form,
    records,
    settings,
    config,
    styleMode = 'nameOnly',
    customFieldKeys,
    origin,
    onProgress,
  } = input;

  if (records.length === 0) {
    throw new Error('Select at least one participant record to batch export certificates.');
  }

  const baseConfig =
    config || form.certificateConfig || createDefaultCertificateConfig(form, settings);
  let effectiveConfig = buildBatchCertificateConfig(baseConfig, styleMode, customFieldKeys);

  if (
    effectiveConfig.templateDataUrl &&
    effectiveConfig.autoMatchTextColor !== false &&
    !effectiveConfig.detectedPrimaryTextColor
  ) {
    const detected = await extractCertificatePrimaryTextColor(
      effectiveConfig.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
    effectiveConfig = buildBatchCertificateConfig(
      effectiveConfig,
      styleMode,
      customFieldKeys,
      detected
    );
  }

  const canvas = document.createElement('canvas');
  const usedNames = new Set<string>();
  const pdfItems: Array<{ fileName: string; pdfBytes: ArrayBuffer }> = [];

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const participantName = resolveParticipantNameForRecord(record, effectiveConfig, i);
    onProgress?.(i, records.length, participantName);

    await renderCertificateToCanvas(canvas, {
      form,
      record,
      settings,
      config: effectiveConfig,
      origin,
      showBoundingGuides: false,
    });

    const pdfDoc = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4',
    });
    const pageW = pdfDoc.internal.pageSize.getWidth();
    const pageH = pdfDoc.internal.pageSize.getHeight();
    const imgData = canvas.toDataURL('image/jpeg', 0.94);
    pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');

    const baseFileName = sanitizeCertificateFileName(participantName, i, usedNames);
    const pdfFileName = `${baseFileName}.pdf`;
    const pdfBytes = pdfDoc.output('arraybuffer');
    pdfItems.push({ fileName: pdfFileName, pdfBytes });

    onProgress?.(i + 1, records.length, participantName);
    // Yield briefly so progress UI stays smooth on large batches
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const zip = await packageCertificatePdfsToZip(pdfItems);
  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
  });
  const fileName = `${slugifyFormTitle(form.title)}_batch_${pdfItems.length}_certificates_pdf.zip`;
  await saveOrShareBlob(zipBlob, fileName, `${form.title} — Batch Certificate PDFs (ZIP)`);

  return {
    fileName,
    count: pdfItems.length,
    pdfFileNames: pdfItems.map((item) => item.fileName),
  };
}


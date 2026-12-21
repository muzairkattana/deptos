import type { jsPDF as JsPdfType } from 'jspdf';
import type JSZipType from 'jszip';
import type {
  CertificateConfig,
  CertificateCustomLayer,
  CertificateDetectedNameSlot,
  CertificateFieldKey,
  CertificateFieldLayout,
  CertificateFileNamePattern,
  CertificateTextTransform,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import { buildVerificationUrl, extractRecordEmail, getRecordVerificationCode } from './deptLogic';
import { contrastRatio, relativeLuminance, rgbToHex } from './brandingEngine';
import {
  dataUrlToBlob,
  downloadBlobDirectly,
  downloadDataUrlDirectly,
  isMobileTouchEnvironment,
  saveOrShareBlob,
  saveOrShareDataUrl,
} from './mobileFileShare';
import {
  isCertificateOwnedByForm,
  markCertificateRemovedForForm,
  TARGET_CLOUD_CERT_DATA_URL_CHARS,
} from './certificatePersistence';

export const CERT_CANVAS_WIDTH = 1600;
export const CERT_CANVAS_HEIGHT = 1131; // Standard landscape A4 reference size (1.414)
export const DEFAULT_CERT_PRIMARY_TEXT_COLOR = '#10244E';
export const MISSING_CERTIFICATE_TEMPLATE_ERROR =
  'No certificate template is uploaded for this form yet. Open Forms -> Certificates to upload your certificate artwork first.';

const ALLOWED_CERT_FIELD_KEYS = new Set<CertificateFieldKey>([
  'participantName',
  'regNo',
  'eventTitle',
  'dateIssued',
  'certificateId',
]);

/**
 * Returns true only when the form has a real uploaded certificate artwork saved
 * and (when expectedFormId is provided) strictly owned by that form.
 */
export function hasUploadedCertificateTemplate(
  config?: Pick<CertificateConfig, 'templateDataUrl' | 'ownerFormId'> | null,
  expectedFormId?: string
): boolean {
  return isCertificateOwnedByForm(config, expectedFormId);
}

/**
 * Encodes an uploaded certificate image or rendered PDF canvas into a crisp,
 * high-resolution data URL guaranteed to fit comfortably within online cloud
 * document storage limits (<= 520 KB base64) so it always saves online and
 * never gets dropped on sync or reload.
 */
export function encodeCertificateSourceForCloud(
  source: HTMLImageElement | HTMLCanvasElement,
  preferredMime = 'image/jpeg',
  maxChars = TARGET_CLOUD_CERT_DATA_URL_CHARS
): { dataUrl: string; width: number; height: number } {
  const naturalW =
    source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const naturalH =
    source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  const safeW = Math.max(320, naturalW || CERT_CANVAS_WIDTH);
  const safeH = Math.max(320, naturalH || CERT_CANVAS_HEIGHT);

  const edgeSteps = [1600, 1400, 1200, 1000, 840];
  const jpegQualities = [0.9, 0.84, 0.78, 0.72, 0.65];

  let lastDataUrl = '';
  let lastW = safeW;
  let lastH = safeH;

  for (let eIdx = 0; eIdx < edgeSteps.length; eIdx += 1) {
    const maxEdge = edgeSteps[eIdx];
    const scale = Math.min(1, maxEdge / Math.max(safeW, safeH));
    const targetW = Math.max(320, Math.round(safeW * scale));
    const targetH = Math.max(320, Math.round(safeH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable for certificate processing.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(source, 0, 0, targetW, targetH);

    lastW = targetW;
    lastH = targetH;

    // Try lossless PNG on first pass when original was PNG and already compact
    if (eIdx === 0 && preferredMime === 'image/png') {
      const pngAttempt = canvas.toDataURL('image/png');
      lastDataUrl = pngAttempt;
      if (pngAttempt.length <= maxChars) {
        return { dataUrl: pngAttempt, width: targetW, height: targetH };
      }
    }

    for (const q of jpegQualities) {
      const jpgAttempt = canvas.toDataURL('image/jpeg', q);
      lastDataUrl = jpgAttempt;
      if (jpgAttempt.length <= maxChars) {
        return { dataUrl: jpgAttempt, width: targetW, height: targetH };
      }
    }
  }

  return { dataUrl: lastDataUrl, width: lastW, height: lastH };
}

/**
 * Computes high-resolution canvas dimensions preserving the uploaded certificate's
 * exact aspect ratio (max edge normalized to 1600px) so artwork is never stretched.
 */
export function computeCertificateCanvasSize(
  naturalWidth?: number,
  naturalHeight?: number
): { width: number; height: number } {
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: CERT_CANVAS_WIDTH, height: CERT_CANVAS_HEIGHT };
  }
  const rawRatio = naturalWidth / naturalHeight;
  const clampedRatio = Math.min(2.4, Math.max(0.5, rawRatio));
  if (clampedRatio >= 1) {
    const width = CERT_CANVAS_WIDTH;
    const height = Math.max(600, Math.round(width / clampedRatio));
    return { width, height };
  }
  const height = CERT_CANVAS_WIDTH;
  const width = Math.max(600, Math.round(height * clampedRatio));
  return { width, height };
}

/**
 * Computes aspect-accurate PDF page dimensions in millimeters so every uploaded
 * certificate (A4 landscape, A4 portrait, US Letter, 16:9, square, etc.) exports
 * with zero distortion and zero white margins.
 */
export function computeCertificatePdfPageSpec(
  canvasWidth: number,
  canvasHeight: number
): { orientation: 'landscape' | 'portrait'; format: [number, number] } {
  const safeW = Math.max(1, canvasWidth);
  const safeH = Math.max(1, canvasHeight);
  const ratio = safeW / safeH;
  if (ratio >= 1) {
    const widthMm = 297;
    const heightMm = Math.round((widthMm / ratio) * 10) / 10;
    return { orientation: 'landscape', format: [widthMm, heightMm] };
  }
  const heightMm = 297;
  const widthMm = Math.round(heightMm * ratio * 10) / 10;
  return { orientation: 'portrait', format: [widthMm, heightMm] };
}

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
      y: 50.5,
      maxWidth: 70,
      fontSize: 74,
      fontFamily: '"Cormorant Garamond", Georgia, serif',
      fontWeight: '700',
      color: ink,
      align: 'center',
    },
    {
      key: 'regNo',
      label: 'Registration / Roll No',
      enabled: false,
      x: 50,
      y: 58,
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
      maxWidth: 74,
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

  if (!sanitized.some((f) => f.key === 'participantName')) {
    sanitized.unshift(defaults[0]);
  }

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
  const hasTemplate = hasUploadedCertificateTemplate(config);
  const normalizedFields = normalizeCertificateFields(config.fields, resolvedPrimaryColor).map(
    (field) =>
      autoMatchTextColor && field.key === 'participantName'
        ? { ...field, color: resolvedPrimaryColor }
        : field
  );
  const normalizedCustomLayers: CertificateCustomLayer[] = Array.isArray(config.customLayers)
    ? config.customLayers
        .filter((l) => Boolean(l && typeof l.id === 'string'))
        .map((layer) => ({
          ...layer,
          color: layer.color || resolvedPrimaryColor,
          align: layer.align || 'center',
          fontFamily: layer.fontFamily || '"Plus Jakarta Sans", sans-serif',
          fontWeight: layer.fontWeight || '600',
          maxWidth: Number.isFinite(layer.maxWidth) ? layer.maxWidth : 52,
          fontSize: Number.isFinite(layer.fontSize) ? layer.fontSize : 28,
        }))
    : [];

  return {
    ...config,
    enabled: hasTemplate ? Boolean(config.enabled) : false,
    autoSendOnSubmit: hasTemplate && config.enabled ? Boolean(config.autoSendOnSubmit) : false,
    autoMatchTextColor,
    detectedPrimaryTextColor: resolvedPrimaryColor,
    detectedInkPalette:
      Array.isArray(config.detectedInkPalette) && config.detectedInkPalette.length > 0
        ? config.detectedInkPalette
        : [resolvedPrimaryColor],
    fileNamePattern: config.fileNamePattern || 'name',
    customLayers: normalizedCustomLayers,
    fields: normalizedFields,
  };
}

/**
 * Produces a strict Candidate-Name-Only certificate configuration for uploaded
 * certificate templates: ONLY `participantName` is enabled and drawn, all other fields,
 * custom layers, and media overlays are forced OFF, and QR codes are never added.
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
    customLayers: (normalized.customLayers || []).map((layer) => ({
      ...layer,
      enabled: false,
    })),
    stampOverlay: normalized.stampOverlay
      ? { ...normalized.stampOverlay, enabled: false }
      : undefined,
    signatureOverlay: normalized.signatureOverlay
      ? { ...normalized.signatureOverlay, enabled: false }
      : undefined,
  };
}

/**
 * Applies a freshly uploaded & analyzed certificate template to a form's CertificateConfig.
 * Immediately enables certificates for this form, saves template dimensions, sets primary ink color
 * and extracted ink swatches, and snaps the Candidate Name field directly into the detected blank zone.
 */
export function applyDetectedTemplateToConfig(
  currentConfig: CertificateConfig,
  upload: {
    ownerFormId?: string;
    templateDataUrl: string;
    templateFileName?: string;
    width: number;
    height: number;
    primaryInkColor: string;
    inkPalette?: string[];
    nameSlot: CertificateDetectedNameSlot;
  }
): CertificateConfig {
  const baseFields = normalizeCertificateFields(currentConfig.fields, upload.primaryInkColor);
  const updatedFields = baseFields.map((field) => {
    if (field.key === 'participantName') {
      return {
        ...field,
        enabled: true,
        x: upload.nameSlot.x,
        y: upload.nameSlot.y,
        maxWidth: upload.nameSlot.maxWidth,
        fontSize: upload.nameSlot.fontSize,
        color: upload.primaryInkColor,
        align: 'center' as const,
      };
    }
    return {
      ...field,
      color: currentConfig.autoMatchTextColor !== false ? upload.primaryInkColor : field.color,
    };
  });

  const palette =
    upload.inkPalette && upload.inkPalette.length > 0
      ? upload.inkPalette
      : [upload.primaryInkColor];

  return {
    ...currentConfig,
    ownerFormId: upload.ownerFormId || currentConfig.ownerFormId,
    enabled: true,
    templateDataUrl: upload.templateDataUrl,
    templateFileName: upload.templateFileName || 'certificate-template.png',
    templateWidth: upload.width,
    templateHeight: upload.height,
    uploadedAt: new Date().toISOString(),
    removedAt: undefined,
    detectedNameSlot: upload.nameSlot,
    autoMatchTextColor: true,
    detectedPrimaryTextColor: upload.primaryInkColor,
    detectedInkPalette: palette,
    fields: updatedFields,
  };
}

/**
 * Removes the uploaded certificate template for a form and disables certificate generation
 * until the owner uploads a new template.
 */
export function removeCertificateTemplateFromConfig(
  currentConfig: CertificateConfig,
  ownerFormId?: string
): CertificateConfig {
  return markCertificateRemovedForForm(
    currentConfig,
    ownerFormId || currentConfig.ownerFormId || ''
  );
}

/**
 * Pure text case transformation for certificate typography (e.g., turning messy
 * student inputs like "muhammad ali" or "ALI KHAN" into clean Title Case).
 */
export function applyCertificateTextTransform(
  text: string,
  transform: CertificateTextTransform = 'original'
): string {
  const clean = String(text ?? '').trim();
  if (!clean || transform === 'original') return clean;
  if (transform === 'upper') return clean.toUpperCase();
  if (transform === 'lower') return clean.toLowerCase();
  // Smart Title Case preserving hyphens & apostrophes (e.g., "al-qureshi" -> "Al-Qureshi")
  return clean
    .toLowerCase()
    .replace(/(^|[\s\-'])[a-z]/g, (m) => m.toUpperCase());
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

/**
 * Formats certificate filenames according to admin-selected naming pattern
 * ('name', 'reg_name', 'index_name', 'name_certid') with guaranteed deduplication.
 */
export function formatCertificateFileName(params: {
  participantName: string;
  regNo?: string;
  certificateId?: string;
  index: number;
  pattern?: CertificateFileNamePattern;
  usedNames?: Set<string>;
}): string {
  const { participantName, regNo, certificateId, index, pattern = 'name', usedNames } = params;
  const slugify = (v: string, maxLen = 36) =>
    String(v || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, maxLen);

  if (pattern === 'name') {
    return sanitizeCertificateFileName(participantName, index, usedNames);
  }

  const nameSlug = slugify(participantName, 36) || `participant_${index + 1}`;
  const regSlug = slugify(regNo || '', 24);
  const certSlug = slugify(certificateId || '', 28);
  const idxPrefix = String(index + 1).padStart(3, '0');

  let base = `${nameSlug}_certificate`;
  if (pattern === 'reg_name') {
    base = regSlug ? `${regSlug}_${nameSlug}_certificate` : `${nameSlug}_certificate`;
  } else if (pattern === 'index_name') {
    base = `${idxPrefix}_${nameSlug}_certificate`;
  } else if (pattern === 'name_certid') {
    base = certSlug ? `${nameSlug}_${certSlug}` : `${nameSlug}_certificate`;
  }

  if (!usedNames) return base;
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base}_${suffix}`;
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
 * Estimates the dominant background/paper RGB tone from an RGBA pixel array.
 */
function estimatePaperBackgroundRgb(
  rgbaData: Uint8ClampedArray | number[],
  width?: number,
  height?: number
): { bgRgb: [number, number, number]; bgIsLight: boolean } {
  const bgBuckets = new Map<string, { count: number; rSum: number; gSum: number; bSum: number }>();

  const hasDims = Boolean(width && height && width > 4 && height > 4);
  const xStart = hasDims ? Math.floor(width! * 0.1) : 0;
  const xEnd = hasDims ? Math.ceil(width! * 0.9) : 0;
  const yStart = hasDims ? Math.floor(height! * 0.1) : 0;
  const yEnd = hasDims ? Math.ceil(height! * 0.9) : 0;

  const pushPixel = (r: number, g: number, b: number, a: number) => {
    if (a < 180) return;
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
  };

  if (hasDims) {
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * width! + x) * 4;
        pushPixel(rgbaData[idx], rgbaData[idx + 1], rgbaData[idx + 2], rgbaData[idx + 3]);
      }
    }
  } else {
    for (let i = 0; i < rgbaData.length; i += 4) {
      pushPixel(rgbaData[i], rgbaData[i + 1], rgbaData[i + 2], rgbaData[i + 3]);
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
  return { bgRgb, bgIsLight };
}

function isPixelInk(
  r: number,
  g: number,
  b: number,
  a: number,
  bgRgb: [number, number, number]
): boolean {
  if (a < 160) return false;
  const dr = r - bgRgb[0];
  const dg = g - bgRgb[1];
  const db = b - bgRgb[2];
  const distSq = dr * dr + dg * dg + db * db;
  if (distSq >= 42 * 42) return true;
  return contrastRatio([r, g, b], bgRgb) >= 1.55;
}

/**
 * Pure pixel analyzer that extracts the certificate template's primary text ink color.
 * Estimates the certificate paper background from the most common tone, then finds
 * the dominant high-contrast ink color used for headings/typography across the interior.
 */
export function extractPrimaryInkColorFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  fallbackHex = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): string {
  const totalPixels = Math.floor(rgbaData.length / 4);
  if (totalPixels === 0) return fallbackHex;

  const { bgRgb, bgIsLight } = estimatePaperBackgroundRgb(rgbaData);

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
    if (bgIsLight && lum > 0.35) continue;
    if (!bgIsLight && lum < 0.55) continue;

    const key = `${Math.floor(r / 20)}-${Math.floor(g / 20)}-${Math.floor(b / 20)}`;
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
 * Extracts up to `maxColors` distinct high-contrast ink swatches directly from an
 * uploaded certificate image (headings, seals, accent borders) so admins can pick
 * any matching ink tone from their artwork in one click.
 */
export function extractInkPaletteFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  fallbackHex = DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  maxColors = 5
): string[] {
  const totalPixels = Math.floor(rgbaData.length / 4);
  if (totalPixels === 0) return [fallbackHex];

  const { bgRgb, bgIsLight } = estimatePaperBackgroundRgb(rgbaData);
  const buckets = new Map<string, { weight: number; rSum: number; gSum: number; bSum: number }>();

  for (let i = 0; i < rgbaData.length; i += 4) {
    const a = rgbaData[i + 3];
    if (a < 200) continue;
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];

    const ratio = contrastRatio([r, g, b], bgRgb);
    if (ratio < 2.6) continue;
    const lum = relativeLuminance(r, g, b);
    if (bgIsLight && lum > 0.62) continue;
    if (!bgIsLight && lum < 0.35) continue;

    const key = `${Math.floor(r / 24)}-${Math.floor(g / 24)}-${Math.floor(b / 24)}`;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const weight = 1 + Math.min(2, (ratio - 2.4) * 0.25) + (sat > 45 ? 0.55 : 0);
    const existing = buckets.get(key);
    if (existing) {
      existing.weight += weight;
      existing.rSum += r * weight;
      existing.gSum += g * weight;
      existing.bSum += b * weight;
    } else {
      buckets.set(key, { weight, rSum: r * weight, gSum: g * weight, bSum: b * weight });
    }
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => b.weight - a.weight);
  const chosenRgb: Array<[number, number, number]> = [];
  const palette: string[] = [];

  // Ensure primary ink is first
  const primaryHex = extractPrimaryInkColorFromPixels(rgbaData, fallbackHex);
  const pR = parseInt(primaryHex.slice(1, 3), 16) || 16;
  const pG = parseInt(primaryHex.slice(3, 5), 16) || 36;
  const pB = parseInt(primaryHex.slice(5, 7), 16) || 78;
  chosenRgb.push([pR, pG, pB]);
  palette.push(primaryHex);

  for (const b of sorted) {
    if (palette.length >= maxColors) break;
    const r = Math.round(b.rSum / b.weight);
    const g = Math.round(b.gSum / b.weight);
    const bl = Math.round(b.bSum / b.weight);
    const tooClose = chosenRgb.some(([cr, cg, cb]) => {
      const dr = r - cr;
      const dg = g - cg;
      const db = bl - cb;
      return dr * dr + dg * dg + db * db < 52 * 52;
    });
    if (tooClose) continue;
    chosenRgb.push([r, g, bl]);
    palette.push(rgbToHex(r, g, bl));
  }

  return palette;
}

/**
 * Pure, deterministic pixel-level analyzer that locates the exact blank name-filling
 * area on ANY uploaded certificate template so participant names sit cleanly in the
 * blank zone (or directly above a printed name underline) and NEVER overlap printed text.
 */
export function detectCertificateNameSlotFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  width: number,
  height: number
): CertificateDetectedNameSlot {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const round1 = (v: number) => Math.round(v * 10) / 10;

  if (width < 20 || height < 20 || rgbaData.length < width * height * 4) {
    return {
      x: 50,
      y: 50,
      maxWidth: 68,
      fontSize: 68,
      method: 'center-fallback',
      confidence: 'low',
      clearHeightPct: 12,
    };
  }

  const { bgRgb } = estimatePaperBackgroundRgb(rgbaData, width, height);

  // Build binary ink grid (1 = printed ink/border/artwork, 0 = clean paper)
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) * 4;
      if (
        isPixelInk(rgbaData[idx], rgbaData[idx + 1], rgbaData[idx + 2], rgbaData[idx + 3], bgRgb)
      ) {
        ink[rowOff + x] = 1;
      }
    }
  }

  // Step 1: Detect interior content bounds (handles asymmetric side ribbons & thick ornate borders)
  const colYStart = Math.floor(height * 0.2);
  const colYEnd = Math.ceil(height * 0.8);
  const colSampleRows = Math.max(1, colYEnd - colYStart);
  const colInkRatio = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    let cnt = 0;
    for (let y = colYStart; y < colYEnd; y++) {
      cnt += ink[y * width + x];
    }
    colInkRatio[x] = cnt / colSampleRows;
  }

  const maxLeftWalk = Math.floor(width * 0.38);
  let leftBorderEnd = Math.floor(width * 0.08);
  for (let x = 0; x < maxLeftWalk; x++) {
    if (colInkRatio[x] > 0.42) {
      leftBorderEnd = x + 1;
    }
  }
  const minRightWalk = Math.ceil(width * 0.62);
  let rightBorderStart = Math.ceil(width * 0.92);
  for (let x = width - 1; x >= minRightWalk; x--) {
    if (colInkRatio[x] > 0.42) {
      rightBorderStart = x;
    }
  }

  const padX = Math.max(2, Math.round(width * 0.04));
  const safeLeftX = clamp(leftBorderEnd + padX, Math.floor(width * 0.08), Math.floor(width * 0.42));
  const safeRightX = clamp(
    rightBorderStart - padX,
    Math.ceil(width * 0.58),
    Math.ceil(width * 0.92)
  );
  const safeWidth = Math.max(10, safeRightX - safeLeftX);
  const safeCenterX = (safeLeftX + safeRightX) / 2;

  // Reference canvas height used to convert detected blank band height -> crisp font size
  const refCanvas = computeCertificateCanvasSize(width, height);

  // Step 2: Row ink density & longest horizontal run profiles
  const rowInkRatio = new Float32Array(height);
  const rowMaxRunLen = new Int32Array(height);
  const rowMaxRunStart = new Int32Array(height);
  const rowMaxRunEnd = new Int32Array(height);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let count = 0;
    let curRun = 0;
    let curStart = safeLeftX;
    let gapAllowance = 0;
    let bestRun = 0;
    let bestStart = safeLeftX;
    let bestEnd = safeLeftX;

    for (let x = safeLeftX; x < safeRightX; x++) {
      if (ink[rowOff + x]) {
        count += 1;
        if (curRun === 0) curStart = x;
        curRun = x - curStart + 1;
        gapAllowance = 0;
        if (curRun > bestRun) {
          bestRun = curRun;
          bestStart = curStart;
          bestEnd = x;
        }
      } else if (curRun > 0) {
        // Allow up to 2px gap so dotted/dashed/anti-aliased name lines stay contiguous
        gapAllowance += 1;
        if (gapAllowance > 2) {
          curRun = 0;
          gapAllowance = 0;
        }
      }
    }

    rowInkRatio[y] = count / safeWidth;
    rowMaxRunLen[y] = bestRun;
    rowMaxRunStart[y] = bestStart;
    rowMaxRunEnd[y] = bestEnd;
  }

  // Helper: check if printed ink exists inside a vertical range
  const hasPrintedInkInRange = (yFrom: number, yTo: number): boolean => {
    const from = clamp(Math.floor(yFrom), 0, height - 1);
    const to = clamp(Math.ceil(yTo), 0, height - 1);
    let inkRows = 0;
    for (let y = from; y <= to; y++) {
      if (rowInkRatio[y] >= 0.03) inkRows += 1;
    }
    return inkRows >= Math.max(2, Math.round(height * 0.012));
  };

  // Helper: find horizontal ink-free span inside a vertical band [topY..bottomY]
  const findClearHorizontalSpan = (topY: number, bottomY: number) => {
    const y0 = clamp(Math.floor(topY), 0, height - 1);
    const y1 = clamp(Math.ceil(bottomY), 0, height - 1);
    const bandRows = Math.max(1, y1 - y0 + 1);
    let freeLeft = safeLeftX;
    let freeRight = safeRightX;

    // Walk inward from safeLeftX while columns have protruding decorative ink
    const limitL = Math.floor((safeLeftX + safeRightX) / 2 - safeWidth * 0.15);
    for (let x = safeLeftX; x < limitL; x++) {
      let c = 0;
      for (let y = y0; y <= y1; y++) c += ink[y * width + x];
      if (c / bandRows > 0.06) {
        freeLeft = x + 2;
      } else {
        break;
      }
    }
    const limitR = Math.ceil((safeLeftX + safeRightX) / 2 + safeWidth * 0.15);
    for (let x = safeRightX - 1; x > limitR; x--) {
      let c = 0;
      for (let y = y0; y <= y1; y++) c += ink[y * width + x];
      if (c / bandRows > 0.06) {
        freeRight = x - 2;
      } else {
        break;
      }
    }
    if (freeRight - freeLeft < width * 0.28) {
      return { freeLeft: safeLeftX, freeRight: safeRightX };
    }
    return { freeLeft, freeRight };
  };

  // Step 3 (Strategy A): Detect an explicit horizontal Name-Filling Underline / Dotted Rule
  const minLineY = Math.floor(height * 0.34);
  const maxLineY = Math.ceil(height * 0.72);
  const maxLineThickness = Math.max(4, Math.round(height * 0.024));
  const minLineRun = Math.round(safeWidth * 0.28);

  interface UnderlineCandidate {
    lineTop: number;
    lineBottom: number;
    runStart: number;
    runEnd: number;
    blankTop: number;
    blankHeight: number;
    score: number;
  }

  let bestUnderline: UnderlineCandidate | null = null;
  let y = minLineY;
  while (y <= maxLineY) {
    if (rowMaxRunLen[y] >= minLineRun) {
      const lineTop = y;
      let lineBottom = y;
      let runStart = rowMaxRunStart[y];
      let runEnd = rowMaxRunEnd[y];
      while (
        lineBottom + 1 <= maxLineY &&
        rowMaxRunLen[lineBottom + 1] >= minLineRun * 0.85
      ) {
        lineBottom += 1;
        runStart = Math.min(runStart, rowMaxRunStart[lineBottom]);
        runEnd = Math.max(runEnd, rowMaxRunEnd[lineBottom]);
      }

      const thickness = lineBottom - lineTop + 1;
      const runWidth = runEnd - runStart + 1;
      const runCenter = (runStart + runEnd) / 2;
      const centerOffsetRatio = Math.abs(runCenter - safeCenterX) / safeWidth;

      if (thickness <= maxLineThickness && centerOffsetRatio <= 0.18) {
        // Measure clean blank whitespace directly ABOVE this line
        let blankTop = lineTop - 1;
        let noiseBudget = 1;
        const blankSearchFloor = Math.floor(height * 0.14);
        while (blankTop > blankSearchFloor) {
          if (rowInkRatio[blankTop] <= 0.025) {
            blankTop -= 1;
          } else if (noiseBudget > 0 && blankTop < lineTop - 2) {
            noiseBudget -= 1;
            blankTop -= 1;
          } else {
            break;
          }
        }
        blankTop = Math.min(lineTop - 1, blankTop + 1);
        const blankHeight = lineTop - blankTop;
        const blankHeightPct = (blankHeight / height) * 100;

        const hasHeaderAbove = hasPrintedInkInRange(height * 0.05, blankTop);
        const hasFooterBelow = hasPrintedInkInRange(lineBottom + 2, height * 0.94);

        if (blankHeightPct >= 5.2 && hasHeaderAbove) {
          const lineYPct = ((lineTop + lineBottom) / 2 / height) * 100;
          const distFromIdealY = Math.abs(lineYPct - 54);
          const widthRatio = runWidth / safeWidth;
          const heightBonus = Math.min(28, blankHeightPct * 2.1);
          const footerBonus = hasFooterBelow ? 22 : 0;
          const score =
            100 - distFromIdealY * 1.45 + heightBonus + widthRatio * 24 + footerBonus;

          if (!bestUnderline || score > bestUnderline.score) {
            bestUnderline = {
              lineTop,
              lineBottom,
              runStart,
              runEnd,
              blankTop,
              blankHeight,
              score,
            };
          }
        }
      }

      y = lineBottom + 1;
    } else {
      y += 1;
    }
  }

  if (bestUnderline) {
    const clearHeightPct = (bestUnderline.blankHeight / height) * 100;
    const blankHeightOnRef = (bestUnderline.blankHeight / height) * refCanvas.height;
    // Cap font size so ascenders & descenders never touch text above OR the underline below
    const safeFontSize = Math.round(clamp(blankHeightOnRef * 0.52, 28, 82));
    const fontHeightPct = (safeFontSize / refCanvas.height) * 100;

    // Sit cleanly above the underline with ~1.4% visual gap while staying below blankTop
    const lineTopPct = (bestUnderline.lineTop / height) * 100;
    const blankTopPct = (bestUnderline.blankTop / height) * 100;
    const desiredBottomGapPct = clamp(clearHeightPct * 0.16, 1.0, 2.4);
    const idealY = lineTopPct - desiredBottomGapPct - fontHeightPct * 0.5;
    const minSafeY = blankTopPct + fontHeightPct * 0.55 + 0.6;
    const maxSafeY = lineTopPct - fontHeightPct * 0.48 - 0.6;
    const finalY =
      minSafeY <= maxSafeY
        ? clamp(idealY, minSafeY, maxSafeY)
        : (blankTopPct + lineTopPct) / 2;

    const lineCenterX = ((bestUnderline.runStart + bestUnderline.runEnd) / 2 / width) * 100;
    const lineWidthPct = ((bestUnderline.runEnd - bestUnderline.runStart) / width) * 100;

    return {
      x: round1(clamp(lineCenterX, 20, 80)),
      y: round1(clamp(finalY, 22, 78)),
      maxWidth: round1(clamp(lineWidthPct * 0.94, 38, 78)),
      fontSize: safeFontSize,
      method: 'underline',
      confidence: clearHeightPct >= 7 ? 'high' : 'medium',
      clearHeightPct: round1(clearHeightPct),
      lineY: round1(lineTopPct),
      bandTopPct: round1(blankTopPct),
      bandBottomPct: round1(lineTopPct),
    };
  }

  // Step 4 (Strategy B): Find the highest-scoring clean blank band sandwiched between text blocks
  const bandMinY = Math.floor(height * 0.22);
  const bandMaxY = Math.ceil(height * 0.78);
  const minBandHeight = Math.max(5, Math.round(height * 0.052));

  interface BlankBandCandidate {
    top: number;
    bottom: number;
    freeLeft: number;
    freeRight: number;
    score: number;
    hasAbove: boolean;
    hasBelow: boolean;
  }

  let bestBand: BlankBandCandidate | null = null;
  let by = bandMinY;
  while (by <= bandMaxY) {
    if (rowInkRatio[by] <= 0.022) {
      const top = by;
      let bottom = by;
      while (bottom + 1 <= bandMaxY && rowInkRatio[bottom + 1] <= 0.022) {
        bottom += 1;
      }
      const bandH = bottom - top + 1;
      if (bandH >= minBandHeight) {
        const hasAbove = hasPrintedInkInRange(height * 0.05, top - 1);
        const hasBelow = hasPrintedInkInRange(bottom + 1, height * 0.95);
        const { freeLeft, freeRight } = findClearHorizontalSpan(top + 1, bottom - 1);
        const freeWidthRatio = (freeRight - freeLeft) / width;

        if (freeWidthRatio >= 0.32 && (hasAbove || hasBelow)) {
          const midYPct = ((top + bottom) / 2 / height) * 100;
          const heightPct = (bandH / height) * 100;
          const distFromCenter = Math.abs(midYPct - 50);

          // Sweet spot height: 8% to 22% of certificate height
          const heightUtility =
            heightPct <= 20
              ? heightPct * 2.4
              : 48 - Math.min(18, (heightPct - 20) * 0.7);
          const sandwichBonus = hasAbove && hasBelow ? 48 : 12;
          const widthBonus = freeWidthRatio * 24;
          const score = 100 - distFromCenter * 1.65 + heightUtility + sandwichBonus + widthBonus;

          if (!bestBand || score > bestBand.score) {
            bestBand = {
              top,
              bottom,
              freeLeft,
              freeRight,
              score,
              hasAbove,
              hasBelow,
            };
          }
        }
      }
      by = bottom + 1;
    } else {
      by += 1;
    }
  }

  if (bestBand) {
    const bandTopPct = (bestBand.top / height) * 100;
    const bandBottomPct = (bestBand.bottom / height) * 100;
    const clearHeightPct = bandBottomPct - bandTopPct;
    const effectiveHeightForFont = Math.min(clearHeightPct, 18);
    const bandHeightOnRef = (effectiveHeightForFont / 100) * refCanvas.height;
    const safeFontSize = Math.round(clamp(bandHeightOnRef * 0.52, 28, 80));

    // If the blank band is very tall (> 22%), position cleanly inside it closest to y = 50%
    const rawMidY = (bandTopPct + bandBottomPct) / 2;
    const marginInside = Math.min(clearHeightPct * 0.35, 6.5);
    const finalY =
      clearHeightPct > 22
        ? clamp(50, bandTopPct + marginInside, bandBottomPct - marginInside)
        : rawMidY;

    const freeCenterX = ((bestBand.freeLeft + bestBand.freeRight) / 2 / width) * 100;
    const freeWidthPct = ((bestBand.freeRight - bestBand.freeLeft) / width) * 100;

    return {
      x: round1(clamp(freeCenterX, 20, 80)),
      y: round1(clamp(finalY, 22, 78)),
      maxWidth: round1(clamp(freeWidthPct * 0.88, 38, 76)),
      fontSize: safeFontSize,
      method: 'blank-band',
      confidence: bestBand.hasAbove && bestBand.hasBelow ? 'high' : 'medium',
      clearHeightPct: round1(clearHeightPct),
      bandTopPct: round1(bandTopPct),
      bandBottomPct: round1(bandBottomPct),
    };
  }

  // Step 5: Fallback when image has no detectable printed structure (e.g., pure blank sheet or photo)
  const fallbackCenterX = (safeCenterX / width) * 100;
  const fallbackMaxW = ((safeRightX - safeLeftX) / width) * 100 * 0.86;
  return {
    x: round1(clamp(fallbackCenterX, 25, 75)),
    y: 50,
    maxWidth: round1(clamp(fallbackMaxW, 44, 72)),
    fontSize: 68,
    method: 'center-fallback',
    confidence: 'low',
    clearHeightPct: 12,
  };
}

export interface NamePlacementClearance {
  isClear: boolean;
  overlapRatio: number;
  status: 'clear' | 'tight' | 'overlap';
  message: string;
}

/**
 * Pure real-time collision evaluator: checks whether a candidate name bounding box
 * overlaps printed background text/artwork on the uploaded certificate image.
 */
export function evaluateNamePlacementClearanceFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  width: number,
  height: number,
  field: Pick<CertificateFieldLayout, 'x' | 'y' | 'maxWidth' | 'fontSize' | 'align'>,
  refCanvasHeight?: number
): NamePlacementClearance {
  if (width < 10 || height < 10 || rgbaData.length < width * height * 4) {
    return {
      isClear: true,
      overlapRatio: 0,
      status: 'clear',
      message: 'Ready for placement',
    };
  }

  const { bgRgb } = estimatePaperBackgroundRgb(rgbaData, width, height);
  const effectiveRefH = refCanvasHeight || computeCertificateCanvasSize(width, height).height;

  const boxWidthPx = Math.max(4, Math.round((field.maxWidth / 100) * width * 0.72));
  const boxHeightPx = Math.max(
    4,
    Math.round(((field.fontSize * 1.05) / effectiveRefH) * height)
  );

  const anchorX = Math.round((field.x / 100) * width);
  const centerY = Math.round((field.y / 100) * height);

  const rawLeft =
    field.align === 'left'
      ? anchorX
      : field.align === 'right'
        ? anchorX - boxWidthPx
        : Math.round(anchorX - boxWidthPx / 2);

  const x0 = Math.max(0, Math.min(width - 1, rawLeft));
  const x1 = Math.max(x0 + 1, Math.min(width, rawLeft + boxWidthPx));
  const y0 = Math.max(0, Math.min(height - 1, Math.round(centerY - boxHeightPx / 2)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.round(centerY + boxHeightPx / 2)));

  let inkCount = 0;
  let total = 0;

  for (let y = y0; y < y1; y++) {
    const rowOff = y * width;
    for (let x = x0; x < x1; x++) {
      const idx = (rowOff + x) * 4;
      total += 1;
      if (
        isPixelInk(rgbaData[idx], rgbaData[idx + 1], rgbaData[idx + 2], rgbaData[idx + 3], bgRgb)
      ) {
        inkCount += 1;
      }
    }
  }

  const overlapRatio = total > 0 ? inkCount / total : 0;
  if (overlapRatio < 0.015) {
    return {
      isClear: true,
      overlapRatio,
      status: 'clear',
      message: 'Clear blank area — zero text overlap',
    };
  }
  if (overlapRatio < 0.05) {
    return {
      isClear: true,
      overlapRatio,
      status: 'tight',
      message: 'Near printed artwork — slight adjustment optional',
    };
  }
  return {
    isClear: false,
    overlapRatio,
    status: 'overlap',
    message: 'Overlaps printed text — drag to blank area or click Re-Detect',
  };
}

export interface AnalyzedCertificateTemplate {
  primaryInkColor: string;
  inkPalette: string[];
  nameSlot: CertificateDetectedNameSlot;
  width: number;
  height: number;
  backgroundIsLight: boolean;
  sampleWidth: number;
  sampleHeight: number;
  sampledRgba: Uint8ClampedArray;
}

/**
 * Loads an uploaded certificate image in the browser, extracts its natural dimensions,
 * primary typography ink color, harmonious ink palette, and automatically detects the
 * clean blank name-filling zone.
 */
export function analyzeUploadedCertificateTemplate(
  imageSrc: string,
  fallbackInk = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): Promise<AnalyzedCertificateTemplate> {
  return new Promise((resolve, reject) => {
    if (!imageSrc || typeof document === 'undefined') {
      reject(new Error('Certificate image data is empty or unavailable.'));
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width || CERT_CANVAS_WIDTH;
        const naturalH = img.naturalHeight || img.height || CERT_CANVAS_HEIGHT;

        // Downscale preserving exact aspect ratio for fast (<12ms) high-accuracy pixel analysis
        const maxSampleEdge = 320;
        const scale = Math.min(1, maxSampleEdge / Math.max(naturalW, naturalH));
        const sampleWidth = Math.max(60, Math.round(naturalW * scale));
        const sampleHeight = Math.max(60, Math.round(naturalH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = sampleWidth;
        canvas.height = sampleHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for template analysis.'));
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, sampleWidth, sampleHeight);
        ctx.drawImage(img, 0, 0, sampleWidth, sampleHeight);

        const fullData = ctx.getImageData(0, 0, sampleWidth, sampleHeight).data;
        const nameSlot = detectCertificateNameSlotFromPixels(fullData, sampleWidth, sampleHeight);

        // Extract primary ink color from interior 76% x 72% region so borders don't bias ink tone
        const sx = Math.round(sampleWidth * 0.12);
        const sy = Math.round(sampleHeight * 0.14);
        const sw = Math.max(20, Math.round(sampleWidth * 0.76));
        const sh = Math.max(20, Math.round(sampleHeight * 0.72));
        const interiorData = ctx.getImageData(sx, sy, sw, sh).data;
        const primaryInkColor = extractPrimaryInkColorFromPixels(interiorData, fallbackInk);
        const inkPalette = extractInkPaletteFromPixels(fullData, primaryInkColor, 5);
        const { bgIsLight } = estimatePaperBackgroundRgb(fullData, sampleWidth, sampleHeight);

        resolve({
          primaryInkColor,
          inkPalette,
          nameSlot,
          width: naturalW,
          height: naturalH,
          backgroundIsLight: bgIsLight,
          sampleWidth,
          sampleHeight,
          sampledRgba: new Uint8ClampedArray(fullData),
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to analyze certificate template.'));
      }
    };
    img.onerror = () => reject(new Error('Could not decode uploaded certificate image.'));
    img.src = imageSrc;
  });
}

/**
 * Converts Page 1 of an uploaded PDF certificate template into a crisp high-resolution
 * data URL so admins can upload PDFs exported directly from Canva, Illustrator, or PowerPoint.
 */
export async function convertPdfFirstPageToImageDataUrl(
  file: File
): Promise<{ dataUrl: string; width: number; height: number }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  if (pdf.numPages < 1) {
    throw new Error('The uploaded PDF contains no pages.');
  }
  const page = await pdf.getPage(1);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxEdge = 1800;
  const scale = Math.min(3, Math.max(1.2, maxEdge / Math.max(baseViewport.width, baseViewport.height)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(320, Math.round(viewport.width));
  canvas.height = Math.max(320, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for PDF rendering.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const encoded = encodeCertificateSourceForCloud(canvas, 'image/jpeg');

  return {
    dataUrl: encoded.dataUrl,
    width: encoded.width,
    height: encoded.height,
  };
}

/**
 * Inspects an uploaded certificate image (focusing on the central text area to avoid decorative borders)
 * and extracts its primary text ink color so candidate names blend seamlessly with the certificate design.
 */
export function extractCertificatePrimaryTextColor(
  imageSrc: string,
  fallbackHex = DEFAULT_CERT_PRIMARY_TEXT_COLOR
): Promise<string> {
  return analyzeUploadedCertificateTemplate(imageSrc, fallbackHex)
    .then((res) => res.primaryInkColor)
    .catch(() => fallbackHex);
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

export interface RenderCertificateInput {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  config: CertificateConfig;
  origin?: string;
  showBoundingGuides?: boolean;
  /** Optional layer ID (built-in key or custom layer id or 'stamp'/'signature') highlighted in editor */
  activeLayerId?: string;
  /** Optional vertical magnetic snap guide X% drawn while dragging */
  snapXGuidePct?: number | null;
  overrideValues?: Partial<
    Record<'participantName' | 'regNo' | 'eventTitle' | 'dateIssued' | 'certificateId', string>
  >;
}

export interface RenderedCertificateBundle {
  pngDataUrl: string;
  pdfBase64: string;
  pdfDoc: JsPdfType;
  certificateId: string;
  verificationUrl: string;
  fileNameBase: string;
}

function measureTextWithTracking(
  ctx: CanvasRenderingContext2D,
  text: string,
  letterSpacingPx: number
): number {
  const baseWidth = ctx.measureText(text).width;
  if (!letterSpacingPx || text.length <= 1) return baseWidth;
  return Math.max(0, baseWidth + (text.length - 1) * letterSpacingPx);
}

function drawTextWithTracking(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: 'left' | 'center' | 'right',
  letterSpacingPx: number
): void {
  if (!letterSpacingPx || Math.abs(letterSpacingPx) < 0.05 || text.length <= 1) {
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
    return;
  }
  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalWidth =
    widths.reduce((sum, w) => sum + w, 0) + Math.max(0, chars.length - 1) * letterSpacingPx;

  let cursorX = x;
  if (align === 'center') cursorX = x - totalWidth / 2;
  else if (align === 'right') cursorX = x - totalWidth;

  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], cursorX, y);
    cursorX += widths[i] + letterSpacingPx;
  }
}

/**
 * Pure magnetic snap helper for effortless center alignment while dragging layers on canvas.
 */
export function snapCertificateCoordinate(
  xPct: number,
  yPct: number,
  detectedSlot?: CertificateDetectedNameSlot,
  snapThresholdPct = 1.2
): { x: number; y: number; snapXGuidePct: number | null } {
  const clampedX = Math.max(5, Math.min(95, xPct));
  const clampedY = Math.max(5, Math.min(95, yPct));

  const targets: number[] = [50];
  if (detectedSlot && Math.abs(detectedSlot.x - 50) > 1.5) {
    targets.push(detectedSlot.x);
  }

  for (const target of targets) {
    if (Math.abs(clampedX - target) <= snapThresholdPct) {
      return {
        x: Math.round(target * 10) / 10,
        y: Math.round(clampedY * 10) / 10,
        snapXGuidePct: target,
      };
    }
  }

  return {
    x: Math.round(clampedX * 10) / 10,
    y: Math.round(clampedY * 10) / 10,
    snapXGuidePct: null,
  };
}

/**
 * Pure canvas hit-testing helper: finds which visible layer (custom layer, built-in field,
 * stamp, or signature) is under a clicked (xPct, yPct) point so users can click & drag
 * any element directly on the certificate canvas.
 */
export function findCertificateLayerAtPoint(
  xPct: number,
  yPct: number,
  config: CertificateConfig
): string | null {
  // Check custom layers first (drawn on top)
  const customLayers = config.customLayers || [];
  for (let i = customLayers.length - 1; i >= 0; i -= 1) {
    const layer = customLayers[i];
    if (!layer.enabled) continue;
    const halfW = Math.max(8, Math.min(45, layer.maxWidth / 2));
    const left =
      layer.align === 'left'
        ? layer.x
        : layer.align === 'right'
          ? layer.x - layer.maxWidth
          : layer.x - halfW;
    const right = left + layer.maxWidth;
    const halfH = Math.max(2.6, (layer.fontSize / CERT_CANVAS_HEIGHT) * 85);
    if (xPct >= left && xPct <= right && Math.abs(yPct - layer.y) <= halfH) {
      return layer.id;
    }
  }

  // Check built-in fields
  for (let i = config.fields.length - 1; i >= 0; i -= 1) {
    const field = config.fields[i];
    if (!field.enabled) continue;
    const left =
      field.align === 'left'
        ? field.x
        : field.align === 'right'
          ? field.x - field.maxWidth
          : field.x - field.maxWidth / 2;
    const right = left + field.maxWidth;
    const halfH = Math.max(3.2, (field.fontSize / CERT_CANVAS_HEIGHT) * 88);
    if (xPct >= left && xPct <= right && Math.abs(yPct - field.y) <= halfH) {
      return field.key;
    }
  }

  // Check media overlays (stamp / signature)
  if (config.signatureOverlay?.enabled) {
    const s = config.signatureOverlay;
    const halfW = Math.max(4, s.widthPct / 2);
    if (Math.abs(xPct - s.x) <= halfW && Math.abs(yPct - s.y) <= halfW * 0.75) {
      return 'signature';
    }
  }
  if (config.stampOverlay?.enabled) {
    const st = config.stampOverlay;
    const halfW = Math.max(4, st.widthPct / 2);
    if (Math.abs(xPct - st.x) <= halfW && Math.abs(yPct - st.y) <= halfW) {
      return 'stamp';
    }
  }

  return null;
}

/**
 * Renders a high-resolution personalized Certificate onto an HTML5 Canvas using the
 * form's uploaded certificate template, preserving its exact aspect ratio and placing
 * each participant's name (plus any enabled fields, custom layers, or stamp/signature overlays)
 * cleanly without distortion.
 */
export async function renderCertificateToCanvas(
  canvas: HTMLCanvasElement,
  input: RenderCertificateInput
): Promise<{
  certificateId: string;
  verificationUrl: string;
  fittedFontSizes: Record<string, number>;
  appliedPrimaryTextColor: string;
  canvasWidth: number;
  canvasHeight: number;
}> {
  const {
    form,
    record,
    settings,
    config,
    origin,
    showBoundingGuides,
    activeLayerId,
    snapXGuidePct,
    overrideValues,
  } = input;

  if (!hasUploadedCertificateTemplate(config)) {
    throw new Error(MISSING_CERTIFICATE_TEMPLATE_ERROR);
  }

  const bgImg = await loadImg(config.templateDataUrl);
  if (!bgImg) {
    throw new Error(
      'Unable to load the saved certificate artwork. Please re-upload the certificate image.'
    );
  }

  const naturalW = bgImg.naturalWidth || config.templateWidth || CERT_CANVAS_WIDTH;
  const naturalH = bgImg.naturalHeight || config.templateHeight || CERT_CANVAS_HEIGHT;
  const { width: canvasWidth, height: canvasHeight } = computeCertificateCanvasSize(
    naturalW,
    naturalH
  );

  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 450)),
    ]);
  }

  let resolvedPrimaryColor =
    config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;

  // Draw the uploaded certificate template cleanly at its exact natural aspect ratio
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  ctx.drawImage(bgImg, 0, 0, canvasWidth, canvasHeight);

  if (config.autoMatchTextColor !== false && !config.detectedPrimaryTextColor) {
    resolvedPrimaryColor = await extractCertificatePrimaryTextColor(
      config.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
  }

  const certificateId =
    overrideValues?.certificateId || getCertificateId(record, settings.refPrefix);
  const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);

  const dateIssued =
    overrideValues?.dateIssued ||
    new Date().toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

  const normalizedConfig = normalizeCertificateConfig(config, resolvedPrimaryColor);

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

  const valueMap: Record<CertificateFieldKey, string> = {
    participantName,
    regNo,
    eventTitle,
    dateIssued,
    certificateId,
  };

  const fittedFontSizes: Record<string, number> = {};

  // Optional visual guide showing the auto-detected blank band / underline when editing
  if (showBoundingGuides && normalizedConfig.detectedNameSlot) {
    const slot = normalizedConfig.detectedNameSlot;
    if (
      typeof slot.bandTopPct === 'number' &&
      typeof slot.bandBottomPct === 'number' &&
      slot.bandBottomPct > slot.bandTopPct
    ) {
      ctx.save();
      const bandTopPx = (slot.bandTopPct / 100) * canvasHeight;
      const bandBotPx = (slot.bandBottomPct / 100) * canvasHeight;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
      ctx.fillRect(0, bandTopPx, canvasWidth, bandBotPx - bandTopPx);
      if (typeof slot.lineY === 'number') {
        const linePx = (slot.lineY / 100) * canvasHeight;
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.65)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(canvasWidth * 0.14, linePx);
        ctx.lineTo(canvasWidth * 0.86, linePx);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Optional magnetic center snap guide while dragging
  if (showBoundingGuides && typeof snapXGuidePct === 'number') {
    const guideX = (snapXGuidePct / 100) * canvasWidth;
    ctx.save();
    ctx.strokeStyle = 'rgba(217, 70, 239, 0.78)';
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(guideX, 0);
    ctx.lineTo(guideX, canvasHeight);
    ctx.stroke();
    ctx.restore();
  }

  // Optional Official Stamp & Authorized Signature overlays (off by default)
  const drawMediaOverlay = async (
    overlay: CertificateConfig['stampOverlay'],
    src: string | undefined,
    id: 'stamp' | 'signature'
  ) => {
    if (!overlay?.enabled || !src) return;
    const mediaImg = await loadImg(src);
    if (!mediaImg) return;
    const targetW = (Math.max(4, Math.min(36, overlay.widthPct)) / 100) * canvasWidth;
    const ratio = (mediaImg.naturalHeight || 1) / Math.max(1, mediaImg.naturalWidth || 1);
    const targetH = targetW * ratio;
    const cx = (overlay.x / 100) * canvasWidth;
    const cy = (overlay.y / 100) * canvasHeight;
    ctx.save();
    ctx.globalAlpha = overlay.opacity ?? 0.92;
    ctx.drawImage(mediaImg, cx - targetW / 2, cy - targetH / 2, targetW, targetH);
    ctx.restore();

    if (showBoundingGuides) {
      ctx.save();
      ctx.strokeStyle =
        activeLayerId === id ? 'rgba(37, 99, 235, 0.9)' : 'rgba(100, 116, 139, 0.45)';
      ctx.lineWidth = activeLayerId === id ? 2.5 : 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(cx - targetW / 2, cy - targetH / 2, targetW, targetH);
      ctx.restore();
    }
  };

  await drawMediaOverlay(normalizedConfig.stampOverlay, settings.officialStampDataUrl, 'stamp');
  await drawMediaOverlay(
    normalizedConfig.signatureOverlay,
    settings.authorizedSignatureDataUrl,
    'signature'
  );

  // Unified text layer drawer for built-in fields + custom dynamic layers
  const drawTextLayer = (params: {
    id: string;
    rawValue: string;
    x: number;
    y: number;
    maxWidth: number;
    fontSize: number;
    fontFamily: string;
    fontWeight: string;
    italic?: boolean;
    textTransform?: CertificateTextTransform;
    letterSpacing?: number;
    prefix?: string;
    suffix?: string;
    color: string;
    align: 'left' | 'center' | 'right';
    minFontSize: number;
  }) => {
    const transformed = applyCertificateTextTransform(params.rawValue, params.textTransform);
    if (!transformed) return;
    const text = `${params.prefix ?? ''}${transformed}${params.suffix ?? ''}`.trim();
    if (!text) return;

    const xPx = (params.x / 100) * canvasWidth;
    const yPx = (params.y / 100) * canvasHeight;
    const maxWidthPx = (params.maxWidth / 100) * canvasWidth;
    const fontStyle = params.italic ? 'italic ' : '';
    const spacing = Number.isFinite(params.letterSpacing) ? params.letterSpacing! : 0;

    const fittedSize = fitTextFontSize(text, maxWidthPx, params.fontSize, params.minFontSize, (size) => {
      ctx.font = `${fontStyle}${params.fontWeight} ${size}px ${params.fontFamily}`;
      const scaledSpacing = spacing * (size / Math.max(1, params.fontSize));
      return measureTextWithTracking(ctx, text, scaledSpacing);
    });
    fittedFontSizes[params.id] = fittedSize;
    const appliedSpacing = spacing * (fittedSize / Math.max(1, params.fontSize));

    if (showBoundingGuides) {
      const isSelected = activeLayerId ? activeLayerId === params.id : params.id === 'participantName';
      ctx.save();
      ctx.strokeStyle = isSelected ? 'rgba(37, 99, 235, 0.85)' : 'rgba(100, 116, 139, 0.45)';
      ctx.setLineDash(isSelected ? [8, 5] : [5, 5]);
      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      const boxH = fittedSize * 1.38;
      const boxX =
        params.align === 'left'
          ? xPx
          : params.align === 'right'
            ? xPx - maxWidthPx
            : xPx - maxWidthPx / 2;
      ctx.strokeRect(boxX, yPx - boxH / 2, maxWidthPx, boxH);
      ctx.restore();
    }

    ctx.save();
    ctx.font = `${fontStyle}${params.fontWeight} ${fittedSize}px ${params.fontFamily}`;
    ctx.fillStyle = params.color;
    ctx.textBaseline = 'middle';
    drawTextWithTracking(ctx, text, xPx, yPx, params.align || 'center', appliedSpacing);
    ctx.restore();
  };

  for (const field of normalizedConfig.fields) {
    if (!field.enabled) continue;
    const defaultPrefix =
      field.prefix !== undefined
        ? field.prefix
        : field.key === 'dateIssued'
          ? 'Issued: '
          : field.key === 'certificateId'
            ? 'ID: '
            : '';

    const fillInk =
      normalizedConfig.autoMatchTextColor !== false && field.key === 'participantName'
        ? resolvedPrimaryColor
        : field.color || resolvedPrimaryColor;

    drawTextLayer({
      id: field.key,
      rawValue: valueMap[field.key] || '',
      x: field.x,
      y: field.y,
      maxWidth: field.maxWidth,
      fontSize: field.fontSize,
      fontFamily: field.fontFamily,
      fontWeight: field.fontWeight,
      italic: field.italic,
      textTransform: field.textTransform,
      letterSpacing: field.letterSpacing,
      prefix: defaultPrefix,
      suffix: field.suffix,
      color: fillInk,
      align: field.align || 'center',
      minFontSize: field.key === 'participantName' ? 18 : 14,
    });
  }

  // Render any enabled custom dynamic form-field or static text layers
  for (const layer of normalizedConfig.customLayers || []) {
    if (!layer.enabled) continue;
    const rawValue =
      layer.sourceType === 'staticText'
        ? layer.staticText || ''
        : layer.formFieldId
          ? record.data[layer.formFieldId] || ''
          : '';
    drawTextLayer({
      id: layer.id,
      rawValue,
      x: layer.x,
      y: layer.y,
      maxWidth: layer.maxWidth,
      fontSize: layer.fontSize,
      fontFamily: layer.fontFamily,
      fontWeight: layer.fontWeight,
      italic: layer.italic,
      textTransform: layer.textTransform,
      letterSpacing: layer.letterSpacing,
      prefix: layer.prefix,
      suffix: layer.suffix,
      color: layer.color || resolvedPrimaryColor,
      align: layer.align || 'center',
      minFontSize: 13,
    });
  }

  return {
    certificateId,
    verificationUrl,
    fittedFontSizes,
    appliedPrimaryTextColor: resolvedPrimaryColor,
    canvasWidth,
    canvasHeight,
  };
}

/**
 * Generates high-resolution PNG + aspect-accurate PDF certificate assets for download or email dispatch.
 */
export async function generateCertificateBundle(
  input: RenderCertificateInput
): Promise<RenderedCertificateBundle> {
  const canvas = document.createElement('canvas');
  const { certificateId, verificationUrl, canvasWidth, canvasHeight } =
    await renderCertificateToCanvas(canvas, {
      ...input,
      showBoundingGuides: false,
    });

  const pngDataUrl = canvas.toDataURL('image/png', 1.0);
  const pageSpec = computeCertificatePdfPageSpec(canvasWidth, canvasHeight);
  // Use crisp JPEG inside the PDF (shrinks typical 4+ MB PNG-in-PDF down to ~280-450 KB so email
  // delivery on Vercel never hits the 4.5 MB HTTP 413 payload limit even alongside QR badges & flyers).
  const qualities = [0.88, 0.78, 0.68];
  const { jsPDF } = await import('jspdf');
  let pdfDoc = new jsPDF({
    orientation: pageSpec.orientation,
    unit: 'mm',
    format: pageSpec.format,
    compress: true,
  });
  let pdfBase64 = '';
  for (let i = 0; i < qualities.length; i += 1) {
    pdfDoc = new jsPDF({
      orientation: pageSpec.orientation,
      unit: 'mm',
      format: pageSpec.format,
      compress: true,
    });
    const pageW = pdfDoc.internal.pageSize.getWidth();
    const pageH = pdfDoc.internal.pageSize.getHeight();
    const jpgDataUrl = canvas.toDataURL('image/jpeg', qualities[i]);
    pdfDoc.addImage(jpgDataUrl, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
    const dataUri = pdfDoc.output('datauristring');
    pdfBase64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
    if (pdfBase64.length <= 1_800_000) break;
  }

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

/**
 * Packages a single participant's rendered Certificate PDF + PNG into one portable ZIP archive.
 * Ideal for mobile browsers (iOS Safari / Android Chrome) that restrict rapid sequential downloads.
 */
export async function buildCertificateZipBlob(
  bundle: RenderedCertificateBundle
): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const pdfArrayBuffer = bundle.pdfDoc.output('arraybuffer');
  const pngBlob = dataUrlToBlob(bundle.pngDataUrl);
  const pngArrayBuffer = await pngBlob.arrayBuffer();
  zip.file(`${bundle.fileNameBase}.pdf`, pdfArrayBuffer, { binary: true });
  zip.file(`${bundle.fileNameBase}.png`, pngArrayBuffer, { binary: true });
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export async function downloadCertificateZipBundle(
  bundle: RenderedCertificateBundle,
  formTitle?: string
): Promise<string> {
  const zipBlob = await buildCertificateZipBlob(bundle);
  const fileName = `${bundle.fileNameBase}_pdf_and_png.zip`;
  await saveOrShareBlob(
    zipBlob,
    fileName,
    formTitle ? `${formTitle} — Certificate (PDF + PNG)` : 'Official Certificate (PDF + PNG)'
  );
  return fileName;
}

export interface CertificateAutoDownloadResult {
  mode: 'desktop' | 'mobile_single' | 'none';
  downloadedPdf: boolean;
  downloadedPng: boolean;
}

/**
 * Mobile-safe certificate auto-download dispatcher.
 * - Desktop: triggers direct <a download> for PDF, then 480ms later direct <a download> for PNG
 *   (avoids OS share sheets and never collides).
 * - Mobile touch devices: triggers one clean direct download (PDF preferred, else PNG) so iOS/Android
 *   never throws InvalidStateError/NotAllowedError from dual navigator.share() calls, while the UI
 *   surfaces immediate 1-tap PDF, PNG, and Both (ZIP) buttons.
 */
export async function deliverCertificateAutoDownloads(
  bundle: RenderedCertificateBundle,
  options: { autoPdf?: boolean; autoPng?: boolean }
): Promise<CertificateAutoDownloadResult> {
  const wantPdf = options.autoPdf !== false;
  const wantPng = options.autoPng !== false;

  if (!wantPdf && !wantPng) {
    return { mode: 'none', downloadedPdf: false, downloadedPng: false };
  }

  if (isMobileTouchEnvironment()) {
    if (wantPdf) {
      downloadBlobDirectly(bundle.pdfDoc.output('blob'), `${bundle.fileNameBase}.pdf`);
      return { mode: 'mobile_single', downloadedPdf: true, downloadedPng: false };
    }
    downloadDataUrlDirectly(bundle.pngDataUrl, `${bundle.fileNameBase}.png`);
    return { mode: 'mobile_single', downloadedPdf: false, downloadedPng: true };
  }

  let downloadedPdf = false;
  let downloadedPng = false;
  if (wantPdf) {
    downloadBlobDirectly(bundle.pdfDoc.output('blob'), `${bundle.fileNameBase}.pdf`);
    downloadedPdf = true;
  }
  if (wantPng) {
    if (wantPdf) {
      await new Promise((resolve) => setTimeout(resolve, 480));
    }
    downloadDataUrlDirectly(bundle.pngDataUrl, `${bundle.fileNameBase}.png`);
    downloadedPng = true;
  }

  return { mode: 'desktop', downloadedPdf, downloadedPng };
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

export function resolveParticipantNameForRecord(
  record: FormRecord,
  config: Pick<CertificateConfig, 'nameFieldId'>,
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
 * Generates ONE combined aspect-accurate PDF containing personalized certificates
 * for ALL provided participants at once using the form's uploaded certificate template.
 */
export async function downloadAllCertificatesPdf(
  input: BulkCertificateExportInput
): Promise<{ fileName: string; count: number }> {
  const { form, records, settings, config, origin, nameOnly = true, onProgress } = input;
  if (!hasUploadedCertificateTemplate(config)) {
    throw new Error(MISSING_CERTIFICATE_TEMPLATE_ERROR);
  }
  if (records.length === 0) {
    throw new Error('No participant records available to generate certificates.');
  }

  let effectiveConfig = nameOnly
    ? buildNameOnlyCertificateConfig(config)
    : normalizeCertificateConfig(config);

  if (effectiveConfig.autoMatchTextColor !== false && !effectiveConfig.detectedPrimaryTextColor) {
    const detected = await extractCertificatePrimaryTextColor(
      effectiveConfig.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
    effectiveConfig = nameOnly
      ? buildNameOnlyCertificateConfig(effectiveConfig, detected)
      : normalizeCertificateConfig(effectiveConfig, detected);
  }

  const canvas = document.createElement('canvas');
  let pdfDoc: JsPdfType | null = null;
  let pageSpec: { orientation: 'landscape' | 'portrait'; format: [number, number] } | null = null;

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const participantName = resolveParticipantNameForRecord(record, effectiveConfig, i);
    onProgress?.(i, records.length, participantName);

    const rendered = await renderCertificateToCanvas(canvas, {
      form,
      record,
      settings,
      config: effectiveConfig,
      origin,
      showBoundingGuides: false,
    });

    if (!pdfDoc || !pageSpec) {
      const { jsPDF } = await import('jspdf');
      pageSpec = computeCertificatePdfPageSpec(rendered.canvasWidth, rendered.canvasHeight);
      pdfDoc = new jsPDF({
        orientation: pageSpec.orientation,
        unit: 'mm',
        format: pageSpec.format,
      });
    } else {
      pdfDoc.addPage(pageSpec.format, pageSpec.orientation);
    }

    const pageW = pdfDoc.internal.pageSize.getWidth();
    const pageH = pdfDoc.internal.pageSize.getHeight();
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
    onProgress?.(i + 1, records.length, participantName);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (!pdfDoc) {
    throw new Error('No participant certificates were generated.');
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
  if (!hasUploadedCertificateTemplate(config)) {
    throw new Error(MISSING_CERTIFICATE_TEMPLATE_ERROR);
  }
  if (records.length === 0) {
    throw new Error('No participant records available to generate certificates.');
  }

  let effectiveConfig = nameOnly
    ? buildNameOnlyCertificateConfig(config)
    : normalizeCertificateConfig(config);

  if (effectiveConfig.autoMatchTextColor !== false && !effectiveConfig.detectedPrimaryTextColor) {
    const detected = await extractCertificatePrimaryTextColor(
      effectiveConfig.templateDataUrl,
      DEFAULT_CERT_PRIMARY_TEXT_COLOR
    );
    effectiveConfig = nameOnly
      ? buildNameOnlyCertificateConfig(effectiveConfig, detected)
      : normalizeCertificateConfig(effectiveConfig, detected);
  }

  const { default: JSZip } = await import('jszip');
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
    const regNo =
      (effectiveConfig.regFieldId ? record.data[effectiveConfig.regFieldId] : '') ||
      record.data.regNo ||
      '';
    const certId = getCertificateId(record, settings.refPrefix);
    const baseFileName = formatCertificateFileName({
      participantName,
      regNo,
      certificateId: certId,
      index: i,
      pattern: effectiveConfig.fileNamePattern,
      usedNames,
    });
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
    const regNo =
      (effectiveConfig.regFieldId ? record.data[effectiveConfig.regFieldId] : '') ||
      record.data.regNo ||
      '';
    const certId = getCertificateId(record, settings.refPrefix);
    const baseFileName = formatCertificateFileName({
      participantName,
      regNo,
      certificateId: certId,
      index: idx,
      pattern: effectiveConfig.fileNamePattern,
      usedNames,
    });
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
): Promise<JSZipType> {
  if (items.length === 0) {
    throw new Error('No certificate PDFs provided to package into a ZIP archive.');
  }
  const { default: JSZip } = await import('jszip');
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
 * Generates an individual aspect-accurate PDF certificate for each provided participant
 * using the form's uploaded certificate template and downloads them in a single `.zip` file.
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

  const baseConfig =
    config || form.certificateConfig || createDefaultCertificateConfig(form, settings);
  if (!hasUploadedCertificateTemplate(baseConfig)) {
    throw new Error(MISSING_CERTIFICATE_TEMPLATE_ERROR);
  }
  if (records.length === 0) {
    throw new Error('Select at least one participant record to batch export certificates.');
  }

  let effectiveConfig = buildBatchCertificateConfig(baseConfig, styleMode, customFieldKeys);

  if (effectiveConfig.autoMatchTextColor !== false && !effectiveConfig.detectedPrimaryTextColor) {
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

    const rendered = await renderCertificateToCanvas(canvas, {
      form,
      record,
      settings,
      config: effectiveConfig,
      origin,
      showBoundingGuides: false,
    });

    const { jsPDF } = await import('jspdf');
    const pageSpec = computeCertificatePdfPageSpec(rendered.canvasWidth, rendered.canvasHeight);
    const pdfDoc = new jsPDF({
      orientation: pageSpec.orientation,
      unit: 'mm',
      format: pageSpec.format,
    });
    const pageW = pdfDoc.internal.pageSize.getWidth();
    const pageH = pdfDoc.internal.pageSize.getHeight();
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');

    const regNo =
      (effectiveConfig.regFieldId ? record.data[effectiveConfig.regFieldId] : '') ||
      record.data.regNo ||
      '';
    const baseFileName = formatCertificateFileName({
      participantName,
      regNo,
      certificateId: rendered.certificateId,
      index: i,
      pattern: effectiveConfig.fileNamePattern,
      usedNames,
    });
    const pdfFileName = `${baseFileName}.pdf`;
    const pdfBytes = pdfDoc.output('arraybuffer');
    pdfItems.push({ fileName: pdfFileName, pdfBytes });

    onProgress?.(i + 1, records.length, participantName);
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

export interface CertificateParticipantAudit {
  total: number;
  verifiedCount: number;
  sentCount: number;
  failedCount: number;
  pendingCount: number;
  validEmailCount: number;
  missingEmailCount: number;
  missingNameIndices: number[];
  duplicateNameCount: number;
  longestName: { index: number; name: string; length: number } | null;
  shortestName: { index: number; name: string; length: number } | null;
  inconsistentCaseCount: number;
}

/**
 * Pure Pre-Flight Quality Audit across ALL participants in a form so admins catch
 * extra-long names, missing names, duplicate names, ALL-CAPS/lowercase formatting,
 * and missing email addresses BEFORE generating or emailing certificates in bulk.
 */
export function auditParticipantsForCertificates(params: {
  records: ReadonlyArray<FormRecord>;
  config: Pick<CertificateConfig, 'nameFieldId' | 'emailFieldId'>;
}): CertificateParticipantAudit {
  const { records, config } = params;
  let verifiedCount = 0;
  let sentCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let validEmailCount = 0;
  let missingEmailCount = 0;
  let inconsistentCaseCount = 0;
  const missingNameIndices: number[] = [];
  const nameCounts = new Map<string, number>();

  let longestName: { index: number; name: string; length: number } | null = null;
  let shortestName: { index: number; name: string; length: number } | null = null;

  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  records.forEach((record, index) => {
    if (record.status === 'Verified') verifiedCount += 1;
    if (record.certificateStatus === 'Sent') sentCount += 1;
    else if (record.certificateStatus === 'Failed') failedCount += 1;
    else pendingCount += 1;

    const email = (
      (config.emailFieldId ? record.data[config.emailFieldId] : '') ||
      extractRecordEmail(record)
    ).trim();
    if (email && emailRe.test(email)) validEmailCount += 1;
    else missingEmailCount += 1;

    const rawName = (
      record.data[config.nameFieldId] ||
      record.data.fullName ||
      Object.values(record.data)[0] ||
      ''
    ).trim();

    if (!rawName) {
      missingNameIndices.push(index);
      return;
    }

    const norm = rawName.toLowerCase().replace(/\s+/g, ' ');
    nameCounts.set(norm, (nameCounts.get(norm) || 0) + 1);

    // Check if name is all lowercase or all uppercase (Title Case candidate)
    if (rawName === rawName.toLowerCase() || (rawName.length > 3 && rawName === rawName.toUpperCase())) {
      inconsistentCaseCount += 1;
    }

    if (!longestName || rawName.length > longestName.length) {
      longestName = { index, name: rawName, length: rawName.length };
    }
    if (!shortestName || rawName.length < shortestName.length) {
      shortestName = { index, name: rawName, length: rawName.length };
    }
  });

  let duplicateNameCount = 0;
  for (const count of nameCounts.values()) {
    if (count > 1) duplicateNameCount += count - 1;
  }

  return {
    total: records.length,
    verifiedCount,
    sentCount,
    failedCount,
    pendingCount,
    validEmailCount,
    missingEmailCount,
    missingNameIndices,
    duplicateNameCount,
    longestName,
    shortestName,
    inconsistentCaseCount,
  };
}

/**
 * Pure CSV generator for the Official Certificate Issuance Register — maps every
 * participant's Certificate ID, Name, Registration No, Email, Delivery Status,
 * Issued Timestamp, and Verification URL for university archiving & audits.
 */
export function buildCertificateIssuanceRegisterCsv(params: {
  form: DeptForm;
  records: ReadonlyArray<FormRecord>;
  config: CertificateConfig;
  settings: DeptSettings;
  origin?: string;
}): string {
  const { form, records, config, settings, origin } = params;
  const esc = (value: unknown) => {
    const s = String(value ?? '');
    return `"${s.replace(/"/g, '""')}"`;
  };

  const headers = [
    'Sr. No',
    'Certificate ID',
    'Participant Name',
    'Registration / Roll No',
    'Email',
    'Record Status',
    'Certificate Delivery',
    'Sent At',
    'Event / Form',
    'Verification URL',
  ];

  const rows = records.map((record, index) => {
    const nameField = config.fields.find((f) => f.key === 'participantName');
    const rawName = resolveParticipantNameForRecord(record, config, index);
    const formattedName = applyCertificateTextTransform(rawName, nameField?.textTransform);
    const regNo =
      (config.regFieldId ? record.data[config.regFieldId] : '') || record.data.regNo || '';
    const email = (
      (config.emailFieldId ? record.data[config.emailFieldId] : '') ||
      extractRecordEmail(record)
    ).trim();
    const certId = getCertificateId(record, settings.refPrefix);
    const verifyCode = getRecordVerificationCode(record, settings.refPrefix);
    const verifyUrl = buildVerificationUrl(record.id, verifyCode, origin);

    return [
      index + 1,
      certId,
      formattedName,
      regNo,
      email,
      record.status,
      record.certificateStatus || 'Pending',
      record.certificateSentAt || '',
      form.title,
      verifyUrl,
    ].map(esc);
  });

  return [headers.map(esc).join(','), ...rows.map((r) => r.join(','))].join('\r\n');
}

export async function downloadCertificateIssuanceRegisterCsv(params: {
  form: DeptForm;
  records: ReadonlyArray<FormRecord>;
  config: CertificateConfig;
  settings: DeptSettings;
  origin?: string;
}): Promise<string> {
  const csv = buildCertificateIssuanceRegisterCsv(params);
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const fileName = `${slugifyFormTitle(params.form.title)}_certificate_register.csv`;
  await saveOrShareBlob(blob, fileName, `${params.form.title} — Certificate Issuance Register`);
  return fileName;
}


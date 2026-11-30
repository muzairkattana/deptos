import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type {
  BuiltInCertificateTheme,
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
export const DEFAULT_CERT_PRIMARY_TEXT_COLOR = '#10244E';

export const BUILT_IN_CERTIFICATE_THEMES: Array<{
  id: BuiltInCertificateTheme;
  name: string;
  subtitle: string;
  primaryHex: string;
  goldHex: string;
  paperHex: string;
}> = [
  {
    id: 'royal-academic',
    name: 'Royal Academic',
    subtitle: 'Deep Navy & Burnished Gold',
    primaryHex: '#10244E',
    goldHex: '#B88A38',
    paperHex: '#FDFBF6',
  },
  {
    id: 'emerald-prestige',
    name: 'Emerald Prestige',
    subtitle: 'Heritage Green & Antique Gold',
    primaryHex: '#0D3B2E',
    goldHex: '#C29842',
    paperHex: '#FBFBF7',
  },
  {
    id: 'modern-executive',
    name: 'Modern Executive',
    subtitle: 'Midnight Slate & Gold Ribbon',
    primaryHex: '#0F172A',
    goldHex: '#C6993F',
    paperHex: '#FFFFFF',
  },
];

export const CERTIFICATE_SUBTITLE_PRESETS = [
  'OF PARTICIPATION',
  'OF ACHIEVEMENT',
  'OF APPRECIATION',
  'OF EXCELLENCE',
  'OF COMPLETION',
  'OF MERIT',
] as const;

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
      y: 50.5,
      maxWidth: 72,
      fontSize: 78,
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
    builtInTheme: 'royal-academic',
    certificateSubtitle: 'OF PARTICIPATION',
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

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  letterSpacing: number
): void {
  if (!text) return;
  if (letterSpacing <= 0) {
    ctx.textAlign = 'center';
    ctx.fillText(text, centerX, y);
    return;
  }
  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalWidth =
    widths.reduce((sum, w) => sum + w, 0) + letterSpacing * Math.max(0, chars.length - 1);
  let cursor = centerX - totalWidth / 2;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursor, y);
    cursor += widths[i] + letterSpacing;
  }
  ctx.textAlign = 'center';
}

function drawGuillocheWatermark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  strokeColor: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.1;

  // Concentric fine geometric rosette petals (diploma security paper pattern)
  const petals = 24;
  for (let i = 0; i < petals; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI * 2) / petals);
    ctx.beginPath();
    ctx.ellipse(0, -radius * 0.42, radius * 0.16, radius * 0.44, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  for (const frac of [0.32, 0.62, 0.86, 0.96]) {
    ctx.beginPath();
    ctx.arc(0, 0, radius * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFiligreeCorner(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scaleX: 1 | -1,
  scaleY: 1 | -1,
  primaryHex: string,
  goldHex: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scaleX, scaleY);

  // Outer architectural L-bracket
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, 62);
  ctx.lineTo(0, 0);
  ctx.lineTo(62, 0);
  ctx.stroke();

  // Inner gold double-step bracket
  ctx.strokeStyle = goldHex;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(10, 48);
  ctx.lineTo(10, 10);
  ctx.lineTo(48, 10);
  ctx.stroke();

  // Graceful curved acanthus flourishes
  ctx.beginPath();
  ctx.moveTo(18, 44);
  ctx.quadraticCurveTo(18, 18, 44, 18);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(26, 36);
  ctx.quadraticCurveTo(26, 26, 36, 26);
  ctx.stroke();

  // Engraved gold corner diamond stud
  ctx.fillStyle = goldHex;
  ctx.beginPath();
  ctx.moveTo(18, 11);
  ctx.lineTo(25, 18);
  ctx.lineTo(18, 25);
  ctx.lineTo(11, 18);
  ctx.closePath();
  ctx.fill();

  // Terminal dots
  ctx.beginPath();
  ctx.arc(54, 10, 3, 0, Math.PI * 2);
  ctx.arc(10, 54, 3, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawGoldFoilMedallionSeal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  primaryHex: string,
  goldDark: string,
  goldMid: string,
  goldLight: string,
  shortLabel: string
): void {
  ctx.save();

  // Dual notched ceremonial ribbon tails behind seal
  const drawTail = (angleRad: number) => {
    ctx.save();
    ctx.translate(cx, cy + 28);
    ctx.rotate(angleRad);
    ctx.beginPath();
    ctx.moveTo(-20, 0);
    ctx.lineTo(20, 0);
    ctx.lineTo(22, 86);
    ctx.lineTo(0, 68);
    ctx.lineTo(-22, 86);
    ctx.closePath();
    ctx.fillStyle = primaryHex;
    ctx.fill();

    // Inner gold trim stripes on ribbon
    ctx.strokeStyle = goldLight;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-13, 6);
    ctx.lineTo(-14, 74);
    ctx.moveTo(13, 6);
    ctx.lineTo(14, 74);
    ctx.stroke();
    ctx.restore();
  };
  drawTail(-0.28);
  drawTail(0.28);

  // Soft drop shadow beneath embossed seal
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;

  // 24-point scalloped metallic gold seal outer contour
  const spikes = 24;
  const outerR = 62;
  const innerR = 54;
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (i * Math.PI) / spikes - Math.PI / 2;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const foilGrad = ctx.createLinearGradient(cx - 56, cy - 56, cx + 56, cy + 56);
  foilGrad.addColorStop(0, goldLight);
  foilGrad.addColorStop(0.32, goldMid);
  foilGrad.addColorStop(0.55, '#F3DF9A');
  foilGrad.addColorStop(0.82, goldDark);
  foilGrad.addColorStop(1, goldMid);
  ctx.fillStyle = foilGrad;
  ctx.fill();
  ctx.restore();

  // Concentric engraved rings
  ctx.strokeStyle = 'rgba(255, 250, 232, 0.72)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 46, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 41, 0, Math.PI * 2);
  ctx.stroke();

  // Deep embossed core disc (luminous warm champagne-gold for crisp legibility)
  const coreGrad = ctx.createRadialGradient(cx - 10, cy - 12, 4, cx, cy, 38);
  coreGrad.addColorStop(0, '#FFF5CC');
  coreGrad.addColorStop(0.62, '#E5C068');
  coreGrad.addColorStop(1, goldDark);
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, 38, 0, Math.PI * 2);
  ctx.fill();

  // Star ring dots
  ctx.fillStyle = 'rgba(255, 252, 238, 0.92)';
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 32, cy + Math.sin(a) * 32, 1.35, 0, Math.PI * 2);
    ctx.fill();
  }

  // Center seal lettering
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = primaryHex;
  const cleanShort = (shortLabel || 'OFFICIAL').trim().toUpperCase().slice(0, 8);
  ctx.font = '800 15.5px "Cinzel", Georgia, serif';
  ctx.fillText(cleanShort, cx, cy - 7);

  // Micro engraved divider inside medallion
  ctx.strokeStyle = 'rgba(16, 36, 78, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 16, cy + 3);
  ctx.lineTo(cx + 16, cy + 3);
  ctx.stroke();

  ctx.font = '700 8.5px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = primaryHex;
  ctx.fillText('OFFICIAL SEAL', cx, cy + 13);

  ctx.restore();
}

function getThemePalette(theme: BuiltInCertificateTheme, brandAccent: string) {
  if (theme === 'emerald-prestige') {
    return {
      primary: '#0D3B2E',
      primarySoft: '#165B46',
      goldDark: '#9A742B',
      goldMid: '#C29842',
      goldLight: '#E8CC7D',
      paperTop: '#FEFEF9',
      paperBottom: '#F5F4EC',
      mutedInk: '#4B5B53',
      subduedInk: '#6B726E',
      isExecutive: false,
    };
  }
  if (theme === 'modern-executive') {
    return {
      primary: '#0F172A',
      primarySoft: brandAccent || '#1E3A8A',
      goldDark: '#9E7529',
      goldMid: '#C6993F',
      goldLight: '#E8CB7A',
      paperTop: '#FFFFFF',
      paperBottom: '#F8FAFC',
      mutedInk: '#475569',
      subduedInk: '#64748B',
      isExecutive: true,
    };
  }
  return {
    primary: '#10244E',
    primarySoft: '#1B3B8C',
    goldDark: '#966E24',
    goldMid: '#B88A38',
    goldLight: '#E5C675',
    paperTop: '#FFFDF8',
    paperBottom: '#F5F0E4',
    mutedInk: '#475569',
    subduedInk: '#6E6250',
    isExecutive: false,
  };
}

/**
 * Draws a museum/university-grade ceremonial certificate template when the organization
 * hasn't uploaded a custom PNG/JPG artwork yet.
 */
async function drawBuiltInCertificateBackground(
  ctx: CanvasRenderingContext2D,
  settings: DeptSettings,
  form: DeptForm,
  options: {
    theme: BuiltInCertificateTheme;
    subtitle: string;
    hasEventTitleOverlay: boolean;
    hasDateOverlay: boolean;
    hasCertIdOverlay: boolean;
    dateIssued: string;
    certificateId: string;
  }
): Promise<string> {
  const w = CERT_CANVAS_WIDTH;
  const h = CERT_CANVAS_HEIGHT;
  const pal = getThemePalette(options.theme, settings.accentColor || '#1B3B8C');
  const [pr, pg, pb] = hexToRgb(pal.primary);
  const [gr, gg, gb] = hexToRgb(pal.goldMid);

  // 1. Archival Paper Base with Subtle Focal Luminance
  const paperGrad = ctx.createLinearGradient(0, 0, w, h);
  paperGrad.addColorStop(0, pal.paperTop);
  paperGrad.addColorStop(0.5, '#FFFFFF');
  paperGrad.addColorStop(1, pal.paperBottom);
  ctx.fillStyle = paperGrad;
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.5, h * 0.45, 60, w * 0.5, h * 0.5, w * 0.65);
  glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.055)`);
  glow.addColorStop(0.6, `rgba(${pr}, ${pg}, ${pb}, 0.015)`);
  glow.addColorStop(1, `rgba(${pr}, ${pg}, ${pb}, 0.04)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // 2. Subtle Diploma Security Guilloché Rosette Watermark
  drawGuillocheWatermark(ctx, w / 2, h * 0.5, 310, `rgba(${gr}, ${gg}, ${gb}, 0.085)`);

  // Metallic gold linear gradient for borders & rules
  const goldGrad = ctx.createLinearGradient(0, 0, w, h);
  goldGrad.addColorStop(0, pal.goldDark);
  goldGrad.addColorStop(0.28, pal.goldLight);
  goldGrad.addColorStop(0.52, pal.goldMid);
  goldGrad.addColorStop(0.76, pal.goldLight);
  goldGrad.addColorStop(1, pal.goldDark);

  if (pal.isExecutive) {
    // === MODERN EXECUTIVE ARCHITECTURAL FRAME ===
    // Left deep architectural ribbon panel
    ctx.fillStyle = pal.primary;
    ctx.fillRect(0, 0, 76, h);
    ctx.fillStyle = goldGrad;
    ctx.fillRect(76, 0, 8, h);

    // Right subtle balancing vertical hairline
    ctx.fillStyle = pal.primary;
    ctx.fillRect(w - 22, 0, 22, h);

    // Top & bottom subtle corner geometric accents
    ctx.strokeStyle = `rgba(${pr}, ${pg}, ${pb}, 0.16)`;
    ctx.lineWidth = 2;
    ctx.strokeRect(112, 42, w - 166, h - 84);

    ctx.strokeStyle = goldGrad;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(124, 54, w - 190, h - 108);

    // Corner gold precision ticks
    drawFiligreeCorner(ctx, 134, 64, 1, 1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, w - 76, 64, -1, 1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, 134, h - 64, 1, -1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, w - 76, h - 64, -1, -1, pal.primary, pal.goldMid);
  } else {
    // === CLASSIC ROYAL / EMERALD CEREMONIAL DIPLOMA FRAME ===
    // Mitered heraldic corner ribbons at all 4 outer corners (tight geometry so inner filigree stays 100% clear)
    const drawCornerRibbon = (cx: number, cy: number, sx: 1 | -1, sy: 1 | -1) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(sx, sy);

      // Deep outer corner triangle
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(136, 0);
      ctx.lineTo(0, 136);
      ctx.closePath();
      ctx.fillStyle = pal.primary;
      ctx.fill();

      // Burnished metallic gold inner ribbon
      ctx.beginPath();
      ctx.moveTo(136, 0);
      ctx.lineTo(154, 0);
      ctx.lineTo(0, 154);
      ctx.lineTo(0, 136);
      ctx.closePath();
      ctx.fillStyle = goldGrad;
      ctx.fill();

      // Secondary delicate accent stripe
      ctx.beginPath();
      ctx.moveTo(106, 0);
      ctx.lineTo(114, 0);
      ctx.lineTo(0, 114);
      ctx.lineTo(0, 106);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 248, 225, 0.34)';
      ctx.fill();

      ctx.restore();
    };
    drawCornerRibbon(0, 0, 1, 1);
    drawCornerRibbon(w, 0, -1, 1);
    drawCornerRibbon(0, h, 1, -1);
    drawCornerRibbon(w, h, -1, -1);

    // Layered engraved border frames
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 10;
    ctx.strokeRect(38, 38, w - 76, h - 76);

    ctx.strokeStyle = goldGrad;
    ctx.lineWidth = 4;
    ctx.strokeRect(54, 54, w - 108, h - 108);

    ctx.strokeStyle = `rgba(${pr}, ${pg}, ${pb}, 0.28)`;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(66, 66, w - 132, h - 132);

    // Fine dotted security micro-frame
    ctx.save();
    ctx.strokeStyle = `rgba(${gr}, ${gg}, ${gb}, 0.45)`;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 7]);
    ctx.strokeRect(74, 74, w - 148, h - 148);
    ctx.restore();

    // Hand-crafted corner filigree brackets cleanly inset inside the ivory frame
    drawFiligreeCorner(ctx, 88, 88, 1, 1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, w - 88, 88, -1, 1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, 88, h - 88, 1, -1, pal.primary, pal.goldMid);
    drawFiligreeCorner(ctx, w - 88, h - 88, -1, -1, pal.primary, pal.goldMid);
  }

  const centerX = pal.isExecutive ? w / 2 + 24 : w / 2;

  // 3. Heraldic Institutional Crest & University / Department Lockup
  const crestSrc = settings.universityLogoDataUrl || settings.logoDataUrl;
  const logoImg = await loadImg(crestSrc);
  if (logoImg) {
    const logoSize = 104;
    const logoY = 148;
    ctx.save();
    // Outer metallic gold halo
    ctx.beginPath();
    ctx.arc(centerX, logoY, logoSize / 2 + 10, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = goldGrad;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(centerX, logoY, logoSize / 2 + 4, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${pr}, ${pg}, ${pb}, 0.25)`;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(centerX, logoY, logoSize / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(logoImg, centerX - logoSize / 2, logoY - logoSize / 2, logoSize, logoSize);
    ctx.restore();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const uniLabel = (settings.universityName || 'UNIVERSITY OF ENGINEERING AND TECHNOLOGY').toUpperCase();
  const fittedUniSize = fitTextFontSize(uniLabel, w * 0.72, 23, 15, (sz) => {
    ctx.font = `700 ${sz}px "Cinzel", Georgia, serif`;
    return ctx.measureText(uniLabel).width + uniLabel.length * 2.4;
  });
  ctx.fillStyle = pal.primary;
  ctx.font = `700 ${fittedUniSize}px "Cinzel", Georgia, serif`;
  drawTrackedText(ctx, uniLabel, centerX, 232, 2.4);

  // Subtle gold diamond divider between University & Department
  const deptLabel = (settings.departmentName || '').toUpperCase();
  if (deptLabel) {
    ctx.fillStyle = pal.goldDark;
    ctx.font = '700 15px "Plus Jakarta Sans", sans-serif';
    drawTrackedText(ctx, deptLabel, centerX, 266, 3.2);
  }

  // 4. Monumental Ceremonial Title Lockup
  ctx.fillStyle = pal.primary;
  ctx.font = '800 62px "Cinzel", Georgia, serif';
  drawTrackedText(ctx, 'CERTIFICATE', centerX, 344, 7.5);

  const cleanSubtitle = (options.subtitle || 'OF PARTICIPATION').trim().toUpperCase();
  ctx.fillStyle = pal.goldDark;
  ctx.font = '700 22px "Cinzel", Georgia, serif';
  const subTextWidth = ctx.measureText(cleanSubtitle).width + cleanSubtitle.length * 4.5;
  drawTrackedText(ctx, cleanSubtitle, centerX, 396, 4.5);

  // Flanked gold ornamental rules on both sides of subtitle
  const ruleHalfGap = subTextWidth / 2 + 24;
  const ruleSpan = 128;
  ctx.strokeStyle = goldGrad;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(centerX - ruleHalfGap - ruleSpan, 396);
  ctx.lineTo(centerX - ruleHalfGap, 396);
  ctx.moveTo(centerX + ruleHalfGap, 396);
  ctx.lineTo(centerX + ruleHalfGap + ruleSpan, 396);
  ctx.stroke();

  // Small gold diamonds capping the subtitle lines
  ctx.fillStyle = pal.goldMid;
  for (const dx of [centerX - ruleHalfGap, centerX + ruleHalfGap]) {
    ctx.beginPath();
    ctx.moveTo(dx, 391);
    ctx.lineTo(dx + 5, 396);
    ctx.lineTo(dx, 401);
    ctx.lineTo(dx - 5, 396);
    ctx.closePath();
    ctx.fill();
  }

  // Refined italic lead-in above candidate name
  ctx.fillStyle = pal.mutedInk;
  ctx.font = 'italic 600 28px "Cormorant Garamond", Georgia, serif';
  ctx.fillText('This certificate is proudly presented to', centerX, 458);

  // 5. Engraved Tapering Flourish Divider Beneath Candidate Name Stage (name sits around y=568)
  const nameRuleY = 634;
  const nameRuleGrad = ctx.createLinearGradient(centerX - 420, nameRuleY, centerX + 420, nameRuleY);
  nameRuleGrad.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0)`);
  nameRuleGrad.addColorStop(0.18, pal.goldMid);
  nameRuleGrad.addColorStop(0.5, pal.primary);
  nameRuleGrad.addColorStop(0.82, pal.goldMid);
  nameRuleGrad.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
  ctx.strokeStyle = nameRuleGrad;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(centerX - 420, nameRuleY);
  ctx.lineTo(centerX + 420, nameRuleY);
  ctx.stroke();

  // Central ornamental gold diamond finial on name rule
  ctx.fillStyle = pal.goldMid;
  ctx.beginPath();
  ctx.moveTo(centerX, nameRuleY - 7);
  ctx.lineTo(centerX + 10, nameRuleY);
  ctx.lineTo(centerX, nameRuleY + 7);
  ctx.lineTo(centerX - 10, nameRuleY);
  ctx.closePath();
  ctx.fill();

  // 6. Citation Prose & Auto-Fitted Event Title
  ctx.fillStyle = pal.mutedInk;
  ctx.font = 'italic 600 27px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(
    'in recognition of active participation and valued contribution to',
    centerX,
    686
  );

  if (!options.hasEventTitleOverlay && form.title.trim()) {
    const cleanTitle = form.title.trim();
    const fittedEventSize = fitTextFontSize(cleanTitle, w * 0.72, 36, 20, (sz) => {
      ctx.font = `700 ${sz}px "Cinzel", "Plus Jakarta Sans", serif`;
      return ctx.measureText(cleanTitle).width;
    });
    ctx.fillStyle = pal.primary;
    ctx.font = `700 ${fittedEventSize}px "Cinzel", "Plus Jakarta Sans", serif`;
    ctx.fillText(cleanTitle, centerX, 744);
  }

  // Optional subtle venue / category subtitle line
  const eventSubMeta = [form.venue?.trim(), settings.departmentName?.trim()]
    .filter(Boolean)
    .join('  ·  ');
  if (eventSubMeta) {
    ctx.fillStyle = pal.subduedInk;
    ctx.font = '500 16px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(eventSubMeta, centerX, 788);
  }

  // 7. Ceremonial Footer: Dual Signature Blocks + Center Gold Foil Seal
  const sigY = 934;
  const leftSigX = pal.isExecutive ? 395 : 365;
  const rightSigX = pal.isExecutive ? w - 345 : w - 365;
  const sigHalfLen = 158;

  // Signature rules with subtle gold highlight
  ctx.strokeStyle = pal.primary;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(leftSigX - sigHalfLen, sigY);
  ctx.lineTo(leftSigX + sigHalfLen, sigY);
  ctx.moveTo(rightSigX - sigHalfLen, sigY);
  ctx.lineTo(rightSigX + sigHalfLen, sigY);
  ctx.stroke();

  ctx.strokeStyle = pal.goldMid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftSigX - sigHalfLen + 24, sigY + 4);
  ctx.lineTo(leftSigX + sigHalfLen - 24, sigY + 4);
  ctx.moveTo(rightSigX - sigHalfLen + 24, sigY + 4);
  ctx.lineTo(rightSigX + sigHalfLen - 24, sigY + 4);
  ctx.stroke();

  if (settings.authorizedSignatureDataUrl) {
    const sigImg = await loadImg(settings.authorizedSignatureDataUrl);
    if (sigImg) {
      ctx.drawImage(sigImg, rightSigX - 90, sigY - 82, 180, 74);
    }
  }

  // Center Embossed Gold Foil Medallion Seal (or custom uploaded official stamp)
  if (settings.officialStampDataUrl) {
    const stampImg = await loadImg(settings.officialStampDataUrl);
    if (stampImg) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.drawImage(stampImg, centerX - 66, sigY - 94, 132, 132);
      ctx.restore();
    }
  } else {
    drawGoldFoilMedallionSeal(
      ctx,
      centerX,
      sigY - 28,
      pal.primary,
      pal.goldDark,
      pal.goldMid,
      pal.goldLight,
      settings.universityShortName || settings.refPrefix || 'OFFICIAL'
    );
  }

  ctx.fillStyle = pal.primary;
  ctx.font = '700 21px "Cinzel", Georgia, serif';
  ctx.fillText(settings.adminName || 'Program Coordinator', leftSigX, sigY + 29);
  ctx.fillText(settings.hodName || 'Head of Department', rightSigX, sigY + 29);

  ctx.fillStyle = pal.mutedInk;
  ctx.font = '600 15px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(settings.adminTitle || 'Program Coordinator', leftSigX, sigY + 54);
  ctx.fillText(settings.hodTitle || 'Head of Department', rightSigX, sigY + 54);

  // 8. Quiet Archival Metadata Footer (inset safely clear of corner filigree & ribbons)
  ctx.font = '500 13px "JetBrains Mono", monospace';
  ctx.fillStyle = pal.subduedInk;
  const footerMetaY = h - 104;
  if (!options.hasDateOverlay && options.dateIssued) {
    ctx.textAlign = 'left';
    ctx.fillText(
      `ISSUED: ${options.dateIssued.toUpperCase()}`,
      pal.isExecutive ? 218 : 184,
      footerMetaY
    );
  }
  if (!options.hasCertIdOverlay && options.certificateId) {
    ctx.textAlign = 'right';
    ctx.fillText(
      `CREDENTIAL ID: ${options.certificateId}`,
      w - (pal.isExecutive ? 168 : 184),
      footerMetaY
    );
  }
  ctx.textAlign = 'center';

  return pal.primary;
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

  // Wait briefly for web fonts (Cinzel, Cormorant Garamond) so canvas renders engraved typography crisply
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 450)),
    ]);
  }

  let resolvedPrimaryColor =
    config.detectedPrimaryTextColor || DEFAULT_CERT_PRIMARY_TEXT_COLOR;

  const normalizedPre = normalizeCertificateConfig(config, resolvedPrimaryColor);
  const hasEventTitleOverlay = normalizedPre.fields.some(
    (f) => f.key === 'eventTitle' && f.enabled
  );
  const hasDateOverlay = normalizedPre.fields.some(
    (f) => f.key === 'dateIssued' && f.enabled
  );
  const hasCertIdOverlay = normalizedPre.fields.some(
    (f) => f.key === 'certificateId' && f.enabled
  );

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

  const activeTheme: BuiltInCertificateTheme = config.builtInTheme || 'royal-academic';
  const activeSubtitle = config.certificateSubtitle || 'OF PARTICIPATION';
  let usingBuiltInTemplate = false;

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
      usingBuiltInTemplate = true;
      resolvedPrimaryColor = await drawBuiltInCertificateBackground(ctx, settings, form, {
        theme: activeTheme,
        subtitle: activeSubtitle,
        hasEventTitleOverlay,
        hasDateOverlay,
        hasCertIdOverlay,
        dateIssued,
        certificateId,
      });
    }
  } else {
    usingBuiltInTemplate = true;
    resolvedPrimaryColor = await drawBuiltInCertificateBackground(ctx, settings, form, {
      theme: activeTheme,
      subtitle: activeSubtitle,
      hasEventTitleOverlay,
      hasDateOverlay,
      hasCertIdOverlay,
      dateIssued,
      certificateId,
    });
  }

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
    dateIssued: `Issued: ${dateIssued}`,
    certificateId: `ID: ${certificateId}`,
  };

  const fittedFontSizes: Record<string, number> = {};
  const executiveXOffsetPx = usingBuiltInTemplate && activeTheme === 'modern-executive' ? 24 : 0;

  for (const field of normalizedConfig.fields) {
    if (!field.enabled) continue;
    const xPx = (field.x / 100) * CERT_CANVAS_WIDTH + executiveXOffsetPx;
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


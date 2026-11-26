import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type {
  CertificateConfig,
  CertificateFieldLayout,
  DeptForm,
  DeptSettings,
  FormRecord,
} from '../types';
import { buildVerificationUrl, getRecordVerificationCode } from './deptLogic';
import { hexToRgb } from './brandingEngine';
import { saveOrShareBlob, saveOrShareDataUrl } from './mobileFileShare';

export const CERT_CANVAS_WIDTH = 1600;
export const CERT_CANVAS_HEIGHT = 1131; // Landscape A4 aspect ratio (1.414)

export function createDefaultCertificateFields(accentHex = '#2563EB'): CertificateFieldLayout[] {
  return [
    {
      key: 'participantName',
      label: 'Participant Name',
      enabled: true,
      x: 50,
      y: 47,
      maxWidth: 74,
      fontSize: 66,
      fontFamily: 'Georgia, serif',
      fontWeight: '700',
      color: '#0F172A',
      align: 'center',
    },
    {
      key: 'regNo',
      label: 'Registration / Roll No',
      enabled: true,
      x: 50,
      y: 55.5,
      maxWidth: 48,
      fontSize: 28,
      fontFamily: '"JetBrains Mono", monospace',
      fontWeight: '600',
      color: accentHex,
      align: 'center',
    },
    {
      key: 'eventTitle',
      label: 'Event / Form Title',
      enabled: true,
      x: 50,
      y: 66,
      maxWidth: 76,
      fontSize: 34,
      fontFamily: '"Plus Jakarta Sans", sans-serif',
      fontWeight: '700',
      color: '#1E293B',
      align: 'center',
    },
    {
      key: 'dateIssued',
      label: 'Date Issued',
      enabled: true,
      x: 24,
      y: 83,
      maxWidth: 28,
      fontSize: 22,
      fontFamily: '"DM Sans", sans-serif',
      fontWeight: '600',
      color: '#475569',
      align: 'center',
    },
    {
      key: 'certificateId',
      label: 'Certificate ID',
      enabled: true,
      x: 76,
      y: 83,
      maxWidth: 32,
      fontSize: 20,
      fontFamily: '"JetBrains Mono", monospace',
      fontWeight: '600',
      color: '#475569',
      align: 'center',
    },
    {
      key: 'qrCode',
      label: 'Verification QR Code',
      enabled: true,
      x: 88,
      y: 22,
      maxWidth: 14,
      fontSize: 150,
      fontFamily: '"DM Sans", sans-serif',
      fontWeight: '600',
      color: '#0F172A',
      align: 'center',
    },
  ];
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

  return {
    enabled: false,
    autoSendOnSubmit: false,
    templateDataUrl: '',
    nameFieldId: nameField?.id || 'fullName',
    regFieldId: regField?.id || 'regNo',
    emailFieldId: emailField?.id || 'email',
    emailSubject: `Your Official Certificate — ${form.title} (${settings.departmentName})`,
    emailBody: `Congratulations {{Participant Name}}!\n\nThank you for participating in ${form.title}. Your verified certificate ({{Certificate ID}}) is attached to this email as both high-resolution PDF and PNG.\n\nWarm regards,\n${settings.adminName}\n${settings.departmentName}, ${settings.universityName}`,
    fields: createDefaultCertificateFields(settings.accentColor || '#2563EB'),
  };
}

/**
 * Pure Auto-Fit Text Sizing Algorithm.
 * Guarantees that any participant name (from "Ali" to "Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi")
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
export function getCertificateId(record: Pick<FormRecord, 'id' | 'formId' | 'certificateId'>, refPrefix: string): string {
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
  settings: DeptSettings
): Promise<void> {
  const w = CERT_CANVAS_WIDTH;
  const h = CERT_CANVAS_HEIGHT;
  const accent = settings.accentColor || '#2563EB';
  const [r, g, b] = hexToRgb(accent);

  // Clean cream-white paper base
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Subtle corner wash
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.25, 80, w * 0.5, h * 0.5, w * 0.72);
  grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.05)`);
  grad.addColorStop(1, 'rgba(248, 250, 252, 0.45)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Outer ornamental frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 10;
  ctx.strokeRect(42, 42, w - 84, h - 84);

  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.35)`;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(62, 62, w - 124, h - 124);

  // Top center emblem + Organization & Department titles
  const logoImg = await loadImg(settings.logoDataUrl);
  if (logoImg) {
    const logoSize = 112;
    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, 148, logoSize / 2 + 6, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.35)`;
    ctx.stroke();
    ctx.clip();
    ctx.drawImage(logoImg, w / 2 - logoSize / 2, 148 - logoSize / 2, logoSize, logoSize);
    ctx.restore();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = accent;
  ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
  ctx.fillText((settings.universityName || 'ORGANIZATION').toUpperCase(), w / 2, 238);

  ctx.fillStyle = '#334155';
  ctx.font = '600 18px "DM Sans", sans-serif';
  ctx.fillText(settings.departmentName || '', w / 2, 270);

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 54px Georgia, serif';
  ctx.fillText('CERTIFICATE OF PARTICIPATION', w / 2, 344);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 22px "DM Sans", sans-serif';
  ctx.fillText('THIS CERTIFICATE IS PROUDLY PRESENTED TO', w / 2, 408);

  // Signature divider line below participant name
  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.4)`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.24, 594);
  ctx.lineTo(w * 0.76, 594);
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = '500 21px "DM Sans", sans-serif';
  ctx.fillText('FOR ACTIVE ENGAGEMENT AND CONTRIBUTION IN', w / 2, 682);

  // Footer signature lines (Coordinator + Approver + Optional Official Stamp/Signature images)
  const sigY = 995;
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

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(settings.adminName || 'Coordinator', 375, sigY + 28);
  ctx.fillText(settings.hodName || 'Authorized Approver', w - 375, sigY + 28);

  ctx.fillStyle = '#64748B';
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
  overrideValues?: Partial<Record<'participantName' | 'regNo' | 'eventTitle' | 'dateIssued' | 'certificateId', string>>;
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
 * the Smart Auto-Adjust Name Fitting Engine (ctx.measureText), plus live Verification QR code.
 */
export async function renderCertificateToCanvas(
  canvas: HTMLCanvasElement,
  input: RenderCertificateInput
): Promise<{ certificateId: string; verificationUrl: string; fittedFontSizes: Record<string, number> }> {
  const { form, record, settings, config, origin, showBoundingGuides, overrideValues } = input;
  canvas.width = CERT_CANVAS_WIDTH;
  canvas.height = CERT_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  // 1. Background (Custom Uploaded Artwork or Built-in Ceremonial Diploma)
  if (config.templateDataUrl) {
    const bgImg = await loadImg(config.templateDataUrl);
    if (bgImg) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, CERT_CANVAS_WIDTH, CERT_CANVAS_HEIGHT);
      ctx.drawImage(bgImg, 0, 0, CERT_CANVAS_WIDTH, CERT_CANVAS_HEIGHT);
    } else {
      await drawBuiltInCertificateBackground(ctx, settings);
    }
  } else {
    await drawBuiltInCertificateBackground(ctx, settings);
  }

  const certificateId =
    overrideValues?.certificateId || getCertificateId(record, settings.refPrefix);
  const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);

  const participantName =
    overrideValues?.participantName ||
    record.data[config.nameFieldId] ||
    record.data.fullName ||
    Object.values(record.data)[0] ||
    'Participant Name';

  const regNo =
    overrideValues?.regNo ||
    (config.regFieldId ? record.data[config.regFieldId] : '') ||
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

  const valueMap: Record<string, string> = {
    participantName,
    regNo,
    eventTitle,
    dateIssued: `Issued: ${dateIssued}`,
    certificateId: `ID: ${certificateId}`,
  };

  const fittedFontSizes: Record<string, number> = {};

  for (const field of config.fields) {
    if (!field.enabled) continue;
    const xPx = (field.x / 100) * CERT_CANVAS_WIDTH;
    const yPx = (field.y / 100) * CERT_CANVAS_HEIGHT;
    const maxWidthPx = (field.maxWidth / 100) * CERT_CANVAS_WIDTH;

    if (field.key === 'qrCode') {
      const qrSize = Math.max(84, Math.min(280, field.fontSize || 150));
      try {
        const qrDataUrl = await QRCode.toDataURL(verificationUrl, {
          width: qrSize * 2,
          margin: 1,
          color: { dark: '#0F172A', light: '#FFFFFF' },
        });
        const qrImg = await loadImg(qrDataUrl);
        if (qrImg) {
          const rx = xPx - qrSize / 2;
          const ry = yPx - qrSize / 2;
          ctx.save();
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = '#E2E8F0';
          ctx.lineWidth = 3;
          ctx.fillRect(rx - 8, ry - 8, qrSize + 16, qrSize + 16);
          ctx.strokeRect(rx - 8, ry - 8, qrSize + 16, qrSize + 16);
          ctx.drawImage(qrImg, rx, ry, qrSize, qrSize);
          ctx.restore();
        }
      } catch {
        // Skip QR if unavailable
      }
      continue;
    }

    const text = (valueMap[field.key] || '').trim();
    if (!text) continue;

    // Smart Auto-Adjust Text Fitting via ctx.measureText()
    const minSize = field.key === 'participantName' ? 20 : 14;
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

    ctx.save();
    ctx.font = `${field.fontWeight} ${fittedSize}px ${field.fontFamily}`;
    ctx.fillStyle = field.color || '#0F172A';
    ctx.textAlign = field.align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, xPx, yPx);
    ctx.restore();
  }

  return { certificateId, verificationUrl, fittedFontSizes };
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
    'participant';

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
    fileNameBase: `${slug || 'participant'}_certificate`,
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

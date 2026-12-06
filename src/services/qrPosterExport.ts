import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { DeptForm, DeptSettings } from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import {
  isInstantCertificateClaimForm,
  normalizeSeminarPin,
  resolveClaimVerificationMode,
} from '../utils/seminarCertificateClaim';
import { saveOrShareBlob, saveOrShareDataUrl } from '../utils/mobileFileShare';

export interface QrPosterExportInput {
  form: DeptForm;
  settings: DeptSettings;
  shareUrl: string;
  includePin?: boolean;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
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

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function slugifyFileName(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'seminar_qr_poster'
  );
}

async function renderQrPosterCanvas(input: QrPosterExportInput): Promise<HTMLCanvasElement> {
  const { form, settings, shareUrl, includePin = true } = input;
  const width = 1600;
  const height = 2260; // Clean A4 portrait aspect ratio (1 : 1.4125)
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable for QR poster generation.');

  const brandColor = settings.extractedLogoColor || settings.accentColor || '#1B3B8C';
  const isCertMode = isInstantCertificateClaimForm(form);
  const verificationMode = resolveClaimVerificationMode(form);
  const pinCode =
    includePin && verificationMode === 'pin'
      ? normalizeSeminarPin(form.certificateConfig?.accessPin)
      : '';
  const showRosterNotice = isCertMode && verificationMode === 'roster';

  // Clean crisp background
  ctx.fillStyle = '#F5F7FB';
  ctx.fillRect(0, 0, width, height);

  // Subtle top architectural panel
  const headerH = 420;
  ctx.fillStyle = '#0B1120';
  ctx.fillRect(0, 0, width, headerH);

  // Brand top stripe
  ctx.fillStyle = brandColor;
  ctx.fillRect(0, 0, width, 18);

  // Institutional crest
  const logoSrc =
    settings.universityLogoDataUrl || settings.logoDataUrl || DEFAULT_UNIVERSITY_LOGO_PATH;
  const logoImg = await loadImage(logoSrc);
  const crestX = 110;
  const crestY = 100;
  const crestSize = 156;
  drawRoundedRect(ctx, crestX, crestY, crestSize, crestSize, 32);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  if (logoImg) {
    const pad = 18;
    ctx.drawImage(logoImg, crestX + pad, crestY + pad, crestSize - pad * 2, crestSize - pad * 2);
  }

  // University & department header text
  ctx.textAlign = 'left';
  ctx.fillStyle = '#93C5FD';
  ctx.font = '700 28px "Plus Jakarta Sans", system-ui, sans-serif';
  const uniName = (settings.universityName || 'University').toUpperCase();
  const uniLines = wrapLines(ctx, uniName, width - 380, 2);
  uniLines.forEach((line, idx) => {
    ctx.fillText(line, 306, 148 + idx * 36);
  });

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 44px "Bricolage Grotesque", "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    settings.departmentName || 'Department Operations',
    306,
    148 + uniLines.length * 36 + 34
  );

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '600 26px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    isCertMode
      ? 'OFFICIAL SEMINAR CERTIFICATE CLAIM PORTAL'
      : 'OFFICIAL REGISTRATION & SUBMISSION PORTAL',
    306,
    148 + uniLines.length * 36 + 80
  );

  // Main elevated poster card
  const cardX = 96;
  const cardY = 340;
  const cardW = width - cardX * 2;
  const cardH = height - cardY - 120;

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
  ctx.shadowBlur = 42;
  ctx.shadowOffsetY = 18;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 42);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 42);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Form Title & Subtitle
  ctx.textAlign = 'center';
  ctx.fillStyle = brandColor;
  ctx.font = '700 26px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    isCertMode ? 'SCAN TO CLAIM YOUR CERTIFICATE' : 'SCAN TO OPEN LIVE FORM',
    width / 2,
    cardY + 96
  );

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 64px "Bricolage Grotesque", "Plus Jakarta Sans", system-ui, sans-serif';
  const titleLines = wrapLines(ctx, form.title || 'Seminar Certificate', cardW - 140, 2);
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, width / 2, cardY + 178 + idx * 76);
  });

  const afterTitleY = cardY + 178 + titleLines.length * 76;

  // Venue / Close time metadata line
  const metaParts: string[] = [];
  if (form.venue) metaParts.push(form.venue);
  if (form.closeAt) {
    const closeDate = new Date(form.closeAt);
    if (!Number.isNaN(closeDate.getTime())) {
      metaParts.push(`Closes ${closeDate.toLocaleString()}`);
    }
  } else if (form.deadline) {
    metaParts.push(`Date: ${form.deadline}`);
  }
  if (metaParts.length > 0) {
    ctx.fillStyle = '#475569';
    ctx.font = '600 28px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(metaParts.join('  ·  '), width / 2, afterTitleY + 14);
  }

  // Giant ultra-high-contrast QR code container
  const qrSize = 760;
  const qrBoxSize = qrSize + 72;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = afterTitleY + 62;

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 36);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 4;
  ctx.stroke();

  const qrDataUrl = await QRCode.toDataURL(shareUrl, {
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: { dark: '#0B1120', light: '#FFFFFF' },
  });
  const qrImg = await loadImage(qrDataUrl);
  if (qrImg) {
    ctx.drawImage(qrImg, qrBoxX + 36, qrBoxY + 36, qrSize, qrSize);
  }

  // Shareable short link pill/strip underneath QR
  const urlY = qrBoxY + qrBoxSize + 64;
  ctx.fillStyle = '#334155';
  ctx.font = '600 28px "JetBrains Mono", monospace';
  const displayUrl = shareUrl.replace(/^https?:\/\//i, '');
  ctx.fillText(displayUrl.slice(0, 62), width / 2, urlY);

  // Optional Seminar Hall PIN or Roster Verification box
  let nextY = urlY + 52;
  if (pinCode) {
    const pinW = 540;
    const pinH = 128;
    const pinX = (width - pinW) / 2;
    drawRoundedRect(ctx, pinX, nextY, pinW, pinH, 24);
    ctx.fillStyle = '#EEF3FC';
    ctx.fill();
    ctx.strokeStyle = brandColor;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.font = '700 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('SEMINAR HALL PIN CODE', width / 2, nextY + 42);

    ctx.fillStyle = '#0B1120';
    ctx.font = '800 54px "JetBrains Mono", monospace';
    ctx.fillText(pinCode.split('').join(' '), width / 2, nextY + 104);
    nextY += pinH + 46;
  } else if (showRosterNotice) {
    const boxW = 920;
    const boxH = 112;
    const boxX = (width - boxW) / 2;
    drawRoundedRect(ctx, boxX, nextY, boxW, boxH, 24);
    ctx.fillStyle = '#ECFDF5';
    ctx.fill();
    ctx.strokeStyle = '#059669';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#065F46';
    ctx.font = '800 23px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('AUTHORIZED SEMINAR ROSTER REQUIRED', width / 2, nextY + 46);

    ctx.fillStyle = '#047857';
    ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(
      'Enter your registered Email or Registration / Roll Number to claim',
      width / 2,
      nextY + 84
    );
    nextY += boxH + 46;
  } else {
    nextY += 28;
  }

  // Clean 3-step instructions hairline strip
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX + 80, nextY);
  ctx.lineTo(cardX + cardW - 80, nextY);
  ctx.stroke();

  const steps = isCertMode
    ? [
        { idx: '01', title: 'Scan QR Code', desc: 'Open with phone camera' },
        { idx: '02', title: 'Enter Details', desc: 'Exact name & email' },
        { idx: '03', title: 'Instant Delivery', desc: 'Auto PDF, PNG & email' },
      ]
    : [
        { idx: '01', title: 'Scan QR Code', desc: 'Open with phone camera' },
        { idx: '02', title: 'Fill the Form', desc: 'Complete required fields' },
        { idx: '03', title: 'Get Confirmation', desc: 'Live submission receipt' },
      ];

  const colW = (cardW - 160) / 3;
  const stepY = nextY + 56;
  steps.forEach((st, i) => {
    const cx = cardX + 80 + colW * i + colW / 2;
    ctx.fillStyle = brandColor;
    ctx.font = '700 26px "JetBrains Mono", monospace';
    ctx.fillText(st.idx, cx, stepY);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 28px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(st.title, cx, stepY + 42);

    ctx.fillStyle = '#64748B';
    ctx.font = '500 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(st.desc, cx, stepY + 76);
  });

  // Quiet institutional footer
  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(
    `${settings.departmentName || 'Department'}  ·  Powered by UZAIR AI STUDIO`,
    width / 2,
    height - 52
  );

  return canvas;
}

export async function downloadSeminarQrPosterPng(input: QrPosterExportInput): Promise<string> {
  const canvas = await renderQrPosterCanvas(input);
  const fileName = `${slugifyFileName(input.form.title)}_qr_poster.png`;
  const dataUrl = canvas.toDataURL('image/png', 1.0);
  await saveOrShareDataUrl(dataUrl, fileName, `${input.form.title} QR Poster (PNG)`);
  return fileName;
}

export async function downloadSeminarQrPosterPdf(input: QrPosterExportInput): Promise<string> {
  const canvas = await renderQrPosterCanvas(input);
  const fileName = `${slugifyFileName(input.form.title)}_qr_poster.pdf`;
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const imgData = canvas.toDataURL('image/jpeg', 0.94);
  pdf.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
  const blob = pdf.output('blob');
  await saveOrShareBlob(blob, fileName, `${input.form.title} QR Poster (PDF)`);
  return fileName;
}

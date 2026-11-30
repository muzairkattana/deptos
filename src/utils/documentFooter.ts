import type { jsPDF } from 'jspdf';

export const DOC_STUDIO_NAME = 'UZAIR AI STUDIO';
export const DOC_STUDIO_PHONE = '+92 343 3885835';
export const DOC_STUDIO_FOOTER_TEXT = `Powered by ${DOC_STUDIO_NAME}  ·  ${DOC_STUDIO_PHONE}`;
export const DOC_STUDIO_WHATSAPP_URL =
  'https://wa.me/923433885835?text=' +
  encodeURIComponent(
    'Assalam-o-Alaikum! I am contacting UZAIR AI STUDIO regarding a document generated from the system.'
  );

/**
 * Renders the subtle centered UZAIR AI STUDIO footer credit with a clickable
 * WhatsApp link on non-certificate PDF documents (Records, Attendance, Passes).
 * Note: Intentionally never called for ceremonial certificates.
 */
export function drawPdfStudioFooter(
  doc: jsPDF,
  pageWidth: number,
  y: number,
  options?: { fontSize?: number; whatsappUrl?: string }
): void {
  const fontSize = options?.fontSize ?? 6.6;
  const waUrl = options?.whatsappUrl ?? DOC_STUDIO_WHATSAPP_URL;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  doc.setTextColor(148, 163, 184);
  doc.text(DOC_STUDIO_FOOTER_TEXT, pageWidth / 2, y, { align: 'center' });

  const textWidth = doc.getTextWidth(DOC_STUDIO_FOOTER_TEXT);
  if (textWidth > 0) {
    doc.link((pageWidth - textWidth) / 2, y - 3, textWidth, 4.8, { url: waUrl });
  }
}

/**
 * Draws the subtle centered UZAIR AI STUDIO credit line onto exported PNG/JPEG
 * canvas documents (Verification Badges, QR Cards, etc.).
 * Note: Intentionally never called for ceremonial certificates.
 */
export function drawCanvasStudioFooter(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  y: number,
  fontPx = 16
): void {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#94A3B8';
  ctx.font = `500 ${fontPx}px "Plus Jakarta Sans", system-ui, Arial, sans-serif`;
  ctx.fillText(DOC_STUDIO_FOOTER_TEXT, canvasWidth / 2, y);
  ctx.restore();
}

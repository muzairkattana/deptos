import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  buildVerificationUrl,
  detectDuplicateRecords,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { saveOrShareBlob } from '../utils/mobileFileShare';
import {
  computePaymentSummary,
  formatMoney,
  getEffectivePayment,
  hasAnyPaymentActivity,
} from '../utils/paymentLedger';
import {
  drawPdfStudioFooter,
} from '../utils/documentFooter';
import {
  enforceExactStringCellsInWorksheet,
  formatCsvCellPreservingPhone,
  isPhoneColumnHeader,
  preserveExactPhoneString,
} from '../utils/phoneFormat';
import {
  formatPassInstitutionLabel,
  isExcludedVerifiedExportColumn,
  truncateTextToMaxWidth,
} from '../utils/passFooterFormat';

function slugifyFileName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function getDateStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function exportRecordsToExcel(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings,
  options?: { scopeLabel?: string }
): string {
  const wb = XLSX.utils.book_new();
  const includePayments = hasAnyPaymentActivity(records, form.paymentConfig);
  const paymentSummary = computePaymentSummary(records, form.paymentConfig);
  const exportFields = form.fields.filter((f) => !isExcludedVerifiedExportColumn(f.label));

  const headers = [
    'S.No',
    ...exportFields.map((f) => f.label),
    ...(includePayments
      ? ['Payment Status', `Amount Paid (${paymentSummary.currency})`, 'Payment Method', `Refunded (${paymentSummary.currency})`, 'Refund Method', 'Payment / Refund Note']
      : []),
    'Submitted At',
  ];
  const phoneColIndices = new Set<number>();
  exportFields.forEach((f, i) => {
    if (f.type === 'phone' || isPhoneColumnHeader(f.label)) {
      phoneColIndices.add(i + 1);
    }
  });

  const rows = records.map((rec, idx) => {
    const p = getEffectivePayment(rec);
    return [
      idx + 1,
      ...exportFields.map((f) => {
        const raw = rec.data[f.id] ?? '';
        return f.type === 'phone' || isPhoneColumnHeader(f.label)
          ? preserveExactPhoneString(raw)
          : String(raw);
      }),
      ...(includePayments
        ? [
            p.status,
            p.amountPaid || 0,
            p.paymentMethod || '',
            p.status === 'Refunded' ? (p.refundAmount ?? p.amountPaid) : 0,
            p.refundMethod || '',
            p.note || '',
          ]
        : []),
      new Date(rec.submittedAt).toLocaleString(),
    ];
  });

  const dataSheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  enforceExactStringCellsInWorksheet(dataSheet as Record<string, any>, phoneColIndices);
  dataSheet['!cols'] = headers.map((h, colIdx) => {
    const maxLen = Math.max(
      h.length,
      ...rows.map((r) => String(r[colIdx] ?? '').length)
    );
    return { wch: Math.min(Math.max(maxLen + 4, 12), 42) };
  });
  XLSX.utils.book_append_sheet(wb, dataSheet, 'Responses');

  const duplicates = detectDuplicateRecords(records).length;

  const summaryRows: (string | number)[][] = [
    ['Organization / University', settings.universityName],
    ['Department / Unit', settings.departmentName],
    ['Tagline', settings.tagline || ''],
    ['Address', settings.address || ''],
    ['Form Title', form.title],
    ...(options?.scopeLabel ? [['Export Scope', options.scopeLabel]] : []),
    ['Reference Prefix', settings.refPrefix],
    ['Generated On', new Date().toLocaleString()],
    ['Prepared By', `${settings.adminName} (${settings.adminTitle})`],
    [],
    ['Summary Metric', 'Count / Amount'],
    ['Total Exported Records', records.length],
    ['Detected Duplicate Groups', duplicates],
  ];

  if (includePayments) {
    summaryRows.push(
      [],
      ['Payment & Refund Ledger', 'Value'],
      ['Unpaid Participants', paymentSummary.unpaidCount],
      ['Paid (Not Yet Refunded)', paymentSummary.paidCount],
      ['Refunded / Repaid Participants', paymentSummary.refundedCount],
      ['Total Collected', formatMoney(paymentSummary.totalCollected, paymentSummary.currency)],
      ['Total Refunded (Repaid)', formatMoney(paymentSummary.totalRefunded, paymentSummary.currency)],
      ['Pending to Refund (Balance Held)', formatMoney(paymentSummary.pendingRefundAmount, paymentSummary.currency)]
    );
  }

  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  summarySheet['!cols'] = [{ wch: 30 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Executive Summary');

  const scopeSuffix = options?.scopeLabel ? `_${slugifyFileName(options.scopeLabel)}` : '';
  const fileName = `${slugifyFileName(form.title)}${scopeSuffix}_${getDateStamp()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export function exportRecordsToCsv(
  form: DeptForm,
  records: FormRecord[],
  options?: { scopeLabel?: string }
): string {
  const includePayments = hasAnyPaymentActivity(records, form.paymentConfig);
  const currency = form.paymentConfig?.currency || 'PKR';
  const exportFields = form.fields.filter((f) => !isExcludedVerifiedExportColumn(f.label));

  const headers = [
    'S.No',
    ...exportFields.map((f) => f.label),
    ...(includePayments
      ? ['Payment Status', `Amount Paid (${currency})`, 'Payment Method', `Refunded (${currency})`, 'Refund Method']
      : []),
    'Submitted At',
  ];
  const lines = [
    headers.map(formatCsvCellPreservingPhone).join(','),
    ...records.map((rec, idx) => {
      const p = getEffectivePayment(rec);
      return [
        String(idx + 1),
        ...exportFields.map((f) => {
          const raw = rec.data[f.id] ?? '';
          return f.type === 'phone' || isPhoneColumnHeader(f.label)
            ? preserveExactPhoneString(raw)
            : String(raw);
        }),
        ...(includePayments
          ? [
              p.status,
              String(p.amountPaid || 0),
              p.paymentMethod || '',
              String(p.status === 'Refunded' ? (p.refundAmount ?? p.amountPaid) : 0),
              p.refundMethod || '',
            ]
          : []),
        new Date(rec.submittedAt).toLocaleString(),
      ]
        .map(formatCsvCellPreservingPhone)
        .join(',');
    }),
  ];

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const scopeSuffix = options?.scopeLabel ? `_${slugifyFileName(options.scopeLabel)}` : '';
  const fileName = `${slugifyFileName(form.title)}${scopeSuffix}_${getDateStamp()}.csv`;
  void saveOrShareBlob(blob, fileName, `${form.title} CSV Export`);
  return fileName;
}

async function loadImageAsDataUrl(src: string): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith('data:image/')) return src;
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [120, 172, 79];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [120, 172, 79];
  return [r, g, b];
}

export async function buildOfficialDepartmentPdf(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<{ doc: jsPDF; fileName: string }> {
  const orientation = form.fields.length > 5 ? 'landscape' : 'portrait';
  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const accentRgb = hexToRgb(settings.accentColor || '#2563EB');

  // Top accent rule
  doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.rect(0, 0, pageWidth, 4, 'F');

  // Official Logo
  const logoData = await loadImageAsDataUrl(settings.logoDataUrl);
  let headerTextX = 14;
  if (logoData) {
    try {
      const format = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(logoData, format, 14, 10, 18, 18);
      headerTextX = 36;
    } catch {
      // Continue cleanly without logo if unsupported format
    }
  }

  // Departmental Letterhead
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.universityName, headerTextX, 16);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.text(settings.departmentName.toUpperCase(), headerTextX, 22);

  if (settings.tagline || settings.address) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      [settings.tagline, settings.address].filter(Boolean).join(' · ').slice(0, 96),
      headerTextX,
      26.8
    );
  }

  const refNo = `${settings.refPrefix}/${String(Math.floor(100 + (records.length * 17) % 899))}`;
  const dateLabel = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Ref No: ${refNo}`, pageWidth - 14, 15, { align: 'right' });
  doc.text(`Date: ${dateLabel}`, pageWidth - 14, 20, { align: 'right' });
  doc.text(`Records: ${records.length}`, pageWidth - 14, 25, { align: 'right' });

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.4);
  doc.line(14, 31, pageWidth - 14, 31);

  // Document Title & Metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(form.title, 14, 39);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  const metaLine = [
    form.category ? `Category: ${form.category}` : null,
    form.venue ? `Venue: ${form.venue}` : null,
    form.deadline ? `Deadline: ${form.deadline}` : null,
  ]
    .filter(Boolean)
    .join('   |   ');
  if (metaLine) {
    doc.text(metaLine, 14, 44.5);
  }

  // Summary Stats Strip (excludes internal Verified column metrics)
  const exportFields = form.fields.filter((f) => !isExcludedVerifiedExportColumn(f.label));

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 48, pageWidth - 28, 12, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Total Exported Records: ${records.length}     |     Columns: ${exportFields.length + 1}     |     Generated: ${new Date().toLocaleDateString()}`,
    19,
    55.5
  );

  // Structured Data Table (Verified/Status column intentionally excluded)
  const head = [['#', ...exportFields.map((f) => f.label)]];
  const body = records.map((rec, idx) => [
    String(idx + 1),
    ...exportFields.map((f) => {
      const val = rec.data[f.id];
      if (!val) return '—';
      return f.type === 'phone' || isPhoneColumnHeader(f.label)
        ? preserveExactPhoneString(val)
        : String(val);
    }),
  ]);

  autoTable(doc, {
    startY: 64,
    head,
    body: body.length > 0 ? body : [['—', 'No records available', ...exportFields.slice(1).map(() => '')]],
    theme: 'grid',
    styles: {
      fontSize: 8.5,
      cellPadding: 2.8,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: accentRgb,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    margin: { left: 14, right: 14, bottom: 38 },
  });

  // Signature Block on final page
  const finalY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 120) + 14;
  let sigY = finalY;
  if (sigY > pageHeight - 34) {
    doc.addPage();
    sigY = 28;
  }

  // Optional Official Stamp & Authorized Signature images on PDF
  if (settings.officialStampDataUrl) {
    try {
      const stampFmt = settings.officialStampDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(settings.officialStampDataUrl, stampFmt, pageWidth / 2 - 11, sigY - 4, 22, 22);
    } catch {
      // Ignore invalid stamp image
    }
  }
  if (settings.authorizedSignatureDataUrl) {
    try {
      const sigFmt = settings.authorizedSignatureDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(settings.authorizedSignatureDataUrl, sigFmt, pageWidth - 72, sigY - 6, 40, 14);
    } catch {
      // Ignore invalid signature image
    }
  }

  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  // Left signature: Coordinator / Admin
  doc.line(18, sigY + 10, 78, sigY + 10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.adminName, 18, sigY + 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.adminTitle, 18, sigY + 19.5);

  // Right signature: Head of Department
  const rightLineX = pageWidth - 78;
  doc.line(rightLineX, sigY + 10, pageWidth - 18, sigY + 10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.hodName, rightLineX, sigY + 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.hodTitle, rightLineX, sigY + 19.5);

  // Page footer numbers + subtle UZAIR AI STUDIO credit
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${settings.departmentName} · Ref ${refNo} · Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 10.5,
      { align: 'center' }
    );
    drawPdfStudioFooter(doc, pageWidth, pageHeight - 5.2, { fontSize: 6.6 });
  }

  const fileName = `${slugifyFileName(form.title)}_official_${getDateStamp()}.pdf`;
  return { doc, fileName };
}

export async function exportRecordsToOfficialPdf(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<string> {
  const { doc, fileName } = await buildOfficialDepartmentPdf(form, records, settings);
  const blob = doc.output('blob');
  await saveOrShareBlob(blob, fileName, `${form.title} Official PDF Report`);
  return fileName;
}

export async function generateOfficialPdfBlob(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<{ blob: Blob; fileName: string }> {
  const { doc, fileName } = await buildOfficialDepartmentPdf(form, records, settings);
  return { blob: doc.output('blob'), fileName };
}

/**
 * Generates an official, well-organized Event Entry Verification Pass & Booklet PDF
 * for an individual participant/entry — complete with organization logo, scannable QR code,
 * verification reference code, participant photo, full field summary, uploaded screenshots/evidence,
 * and coordinator + leadership sign-off block.
 */
export async function buildEntryVerificationPdf(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<{ doc: jsPDF; fileName: string; qrDataUrl: string; verificationCode: string; verificationUrl: string }> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const accentRgb = hexToRgb(settings.accentColor || '#2563EB');

  const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);
  const qrDataUrl = await QRCode.toDataURL(verificationUrl, {
    width: 360,
    margin: 2,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });

  const participantName =
    record.data.fullName || Object.values(record.data)[0] || `Entry ${record.id}`;
  const regNo = record.data.regNo || record.id;
  const issueDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  // Outer clean document frame & top emerald accent band
  doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.rect(0, 0, pageWidth, 5.5, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.35);
  doc.roundedRect(9, 10, pageWidth - 18, pageHeight - 22, 4, 4, 'S');

  // Official Letterhead Header with Organization Logo
  const logoData = await loadImageAsDataUrl(settings.logoDataUrl);
  let headerX = 16;
  if (logoData) {
    try {
      const format = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(logoData, format, 16, 15, 22, 22);
      headerX = 42;
    } catch {
      // Fallback cleanly if image cannot decode
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.text(settings.universityName.toUpperCase(), headerX, 20.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.departmentName, headerX, 27);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('OFFICIAL EVENT ENTRY & VERIFICATION BOOKLET', headerX, 33);

  // Right-aligned status pill & issued date
  const statusColors: Record<string, [number, number, number]> = {
    Verified: [22, 163, 74],
    Pending: [217, 119, 6],
    Flagged: [220, 38, 38],
  };
  const badgeRgb = statusColors[record.status] || accentRgb;
  doc.setFillColor(badgeRgb[0], badgeRgb[1], badgeRgb[2]);
  doc.roundedRect(pageWidth - 46, 16, 30, 8, 2, 2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(255, 255, 255);
  doc.text(record.status.toUpperCase(), pageWidth - 31, 21.3, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Issued: ${issueDate}`, pageWidth - 16, 29.5, { align: 'right' });
  doc.text(`Ref: ${settings.refPrefix}`, pageWidth - 16, 34, { align: 'right' });

  doc.setDrawColor(226, 232, 240);
  doc.line(15, 41, pageWidth - 15, 41);

  // Event & Verification Hero Banner Box
  doc.setFillColor(236, 245, 230);
  doc.setDrawColor(187, 216, 164);
  doc.roundedRect(15, 45, pageWidth - 30, 24, 3, 3, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(15, 23, 42);
  doc.text(form.title, 20, 53);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  const eventMeta = [
    form.category ? `Category: ${form.category}` : null,
    form.venue ? `Venue: ${form.venue}` : null,
    form.deadline ? `Date/Deadline: ${form.deadline}` : null,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(eventMeta || 'Departmental Registration & Attendance Verification', 20, 59.5);

  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(38, 71, 17);
  doc.text(`VERIFICATION CODE: ${verificationCode}`, 20, 65.5);

  // 2-Column Pass Card: Left = Participant Profile (+ Photo if attached), Right = Live QR Verification Block
  const cardY = 74;
  const cardH = 54;
  // Left Box (114mm wide)
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(15, cardY, 118, cardH, 3, 3, 'FD');

  const primaryPhoto = (record.attachments || []).find((a) => a.kind === 'photo') || (record.attachments || [])[0];
  let profileTextX = 20;
  if (primaryPhoto?.dataUrl) {
    try {
      const pFmt = primaryPhoto.dataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(20, cardY + 7, 30, 36, 2, 2, 'S');
      doc.addImage(primaryPhoto.dataUrl, pFmt, 20.5, cardY + 7.5, 29, 35);
      profileTextX = 55;
    } catch {
      profileTextX = 20;
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('REGISTERED PARTICIPANT', profileTextX, cardY + 11);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(doc.splitTextToSize(participantName, 128 - profileTextX).slice(0, 2), profileTextX, cardY + 18);

  doc.setFont('courier', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.text(regNo, profileTextX, cardY + 29);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  const subDetails = [
    record.data.semester ? `Semester: ${record.data.semester}` : null,
    record.data.section ? `Section: ${record.data.section}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (subDetails) {
    doc.text(subDetails, profileTextX, cardY + 35.5);
  }
  doc.text(
    `Submitted: ${new Date(record.submittedAt).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })}`,
    profileTextX,
    cardY + 42
  );
  doc.text(`Entry ID: ${record.id}`, profileTextX, cardY + 47.5);

  // Right Box: QR Code Verification Module (58mm wide)
  const qrBoxX = 137;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(qrBoxX, cardY, 58, cardH, 3, 3, 'FD');

  doc.addImage(qrDataUrl, 'PNG', qrBoxX + 10, cardY + 4.5, 38, 38);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  doc.text('SCAN TO VERIFY ENTRY', qrBoxX + 29, cardY + 46.5, { align: 'center' });
  doc.setFont('courier', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(71, 85, 105);
  doc.text(verificationCode.slice(-14), qrBoxX + 29, cardY + 51, { align: 'center' });

  // Complete Entry Details Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Complete Registration & Entry Record', 15, 137);

  const tableRows: string[][] = form.fields
    .filter((f) => !isExcludedVerifiedExportColumn(f.label))
    .map((f) => {
      const val = record.data[f.id];
      if (!val) return [f.label, '—'];
      return [
        f.label,
        f.type === 'phone' || isPhoneColumnHeader(f.label)
          ? preserveExactPhoneString(val)
          : String(val),
      ];
    });
  if (record.notes?.trim()) {
    tableRows.push(['Departmental Admin Note', record.notes.trim()]);
  }

  autoTable(doc, {
    startY: 140,
    head: [['Field / Attribute', 'Recorded Information']],
    body: tableRows,
    theme: 'grid',
    styles: {
      fontSize: 8.5,
      cellPadding: 3,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: accentRgb,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 56, fontStyle: 'bold', fillColor: [248, 250, 252], textColor: [51, 65, 85] },
      1: { cellWidth: 124 },
    },
    margin: { left: 15, right: 15, bottom: 38 },
  });

  // Attached Screenshots / Supporting Photos Section
  const extraAttachments = (record.attachments || []).filter((a) => a.id !== primaryPhoto?.id || record.attachments!.length === 1);
  let cursorY =
    ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 215) + 10;

  if (extraAttachments.length > 0) {
    if (cursorY > pageHeight - 86) {
      doc.addPage();
      doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
      doc.rect(0, 0, pageWidth, 4, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(9, 10, pageWidth - 18, pageHeight - 22, 4, 4, 'S');
      cursorY = 20;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Attached Entry Photos & Verification Screenshots', 15, cursorY);
    cursorY += 5;

    let col = 0;
    const imgW = 86;
    const imgH = 54;
    for (const att of extraAttachments.slice(0, 4)) {
      if (cursorY + imgH + 14 > pageHeight - 24) {
        doc.addPage();
        doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
        doc.rect(0, 0, pageWidth, 4, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(9, 10, pageWidth - 18, pageHeight - 22, 4, 4, 'S');
        cursorY = 20;
        col = 0;
      }
      const x = col === 0 ? 15 : 109;
      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(x, cursorY, imgW, imgH + 9, 2.5, 2.5, 'FD');
      try {
        const fmt = att.dataUrl.includes('image/png') ? 'PNG' : 'JPEG';
        doc.addImage(att.dataUrl, fmt, x + 2, cursorY + 2, imgW - 4, imgH - 2);
      } catch {
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text('Attachment preview unavailable', x + 6, cursorY + 26);
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      doc.text(
        `${att.kind.toUpperCase()} · ${att.name.slice(0, 32)}`,
        x + 3,
        cursorY + imgH + 5.8
      );

      if (col === 1) {
        col = 0;
        cursorY += imgH + 13;
      } else {
        col = 1;
      }
    }
    if (col === 1) {
      cursorY += imgH + 13;
    }
  }

  // Official Sign-off & Stamp Block
  if (cursorY > pageHeight - 36) {
    doc.addPage();
    doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
    doc.rect(0, 0, pageWidth, 4, 'F');
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(9, 10, pageWidth - 18, pageHeight - 22, 4, 4, 'S');
    cursorY = 26;
  }

  const sigY = Math.max(cursorY + 6, pageHeight - 40);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);

  doc.line(18, sigY + 9, 80, sigY + 9);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.adminName, 18, sigY + 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.adminTitle, 18, sigY + 18.2);

  const rightSigX = pageWidth - 80;
  doc.line(rightSigX, sigY + 9, pageWidth - 18, sigY + 9);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.hodName, rightSigX, sigY + 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.hodTitle, rightSigX, sigY + 18.2);

  // Clean, non-overflowing page footer on every page
  const totalPages = doc.getNumberOfPages();
  const institutionLabel = formatPassInstitutionLabel(
    settings.departmentName,
    settings.universityName
  );
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(15, pageHeight - 18.5, pageWidth - 15, pageHeight - 18.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    const rightMeta = `${verificationCode} · Page ${p} of ${totalPages}`;
    const rightWidth = doc.getTextWidth(rightMeta);
    const maxLeftWidth = Math.max(40, pageWidth - 34 - rightWidth);
    const fittedInstitution = truncateTextToMaxWidth(
      institutionLabel,
      maxLeftWidth,
      (candidate) => doc.getTextWidth(candidate)
    );
    if (fittedInstitution) {
      doc.text(fittedInstitution, 15, pageHeight - 13.8);
    }
    doc.text(rightMeta, pageWidth - 15, pageHeight - 13.8, { align: 'right' });
  }

  const fileName = `${slugifyFileName(participantName)}_${slugifyFileName(regNo)}_verification_pass.pdf`;
  return { doc, fileName, qrDataUrl, verificationCode, verificationUrl };
}

export async function downloadEntryVerificationPdf(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<string> {
  const { doc, fileName } = await buildEntryVerificationPdf(form, record, settings, origin);
  const blob = doc.output('blob');
  await saveOrShareBlob(blob, fileName, `${form.title} Verification Pass`);
  return fileName;
}

export async function generateEntryVerificationPdfBase64(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<{
  pdfBase64: string;
  fileName: string;
  qrDataUrl: string;
  verificationCode: string;
  verificationUrl: string;
}> {
  const { doc, fileName, qrDataUrl, verificationCode, verificationUrl } =
    await buildEntryVerificationPdf(form, record, settings, origin);
  const dataUri = doc.output('datauristring');
  const pdfBase64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  return { pdfBase64, fileName, qrDataUrl, verificationCode, verificationUrl };
}

function loadCanvasImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRectPath(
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
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWrappedCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 2
): number {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return y;
  let line = '';
  let currentY = y;
  let lineCount = 0;

  for (let i = 0; i < words.length; i++) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      lineCount++;
      if (lineCount >= maxLines) {
        let truncated = line;
        while (ctx.measureText(`${truncated}…`).width > maxWidth && truncated.length > 2) {
          truncated = truncated.slice(0, -1);
        }
        ctx.fillText(`${truncated}…`, x, currentY);
        return currentY + lineHeight;
      }
      ctx.fillText(line, x, currentY);
      line = words[i];
      currentY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) {
    ctx.fillText(line, x, currentY);
    currentY += lineHeight;
  }
  return currentY;
}

/**
 * Renders a crisp high-resolution Official Verification Badge PNG (1200x1520)
 * featuring institutional branding, event info, participant identity, scannable QR pass, and verification code.
 */
export async function buildEntryVerificationPng(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<{
  blob: Blob;
  dataUrl: string;
  fileName: string;
  verificationCode: string;
  verificationUrl: string;
}> {
  const width = 1200;
  const height = 1520;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas rendering context unavailable.');
  }

  const accent = settings.accentColor || '#14532D';
  const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);
  const qrDataUrl = await QRCode.toDataURL(verificationUrl, {
    width: 440,
    margin: 2,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });

  const participantName =
    record.data.fullName || Object.values(record.data).find((v) => v.trim()) || `Entry ${record.id}`;
  const regNo = record.data.regNo || record.id;
  const issueDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  // Outer neutral canvas
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, width, height);

  // Main Badge Card
  const pad = 44;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;
  drawRoundedRectPath(ctx, pad, pad, cardW, cardH, 36);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();

  // Clip inner top accent header band
  ctx.save();
  drawRoundedRectPath(ctx, pad, pad, cardW, cardH, 36);
  ctx.clip();
  ctx.fillStyle = accent;
  ctx.fillRect(pad, pad, cardW, 24);
  ctx.restore();

  // Institutional Header
  const logoSrc = settings.universityLogoDataUrl || settings.logoDataUrl;
  const logoImg = await loadCanvasImage(logoSrc);
  let headerTextX = pad + 54;
  if (logoImg) {
    drawRoundedRectPath(ctx, pad + 54, pad + 62, 112, 112, 24);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();
    ctx.drawImage(logoImg, pad + 68, pad + 76, 84, 84);
    headerTextX = pad + 190;
  }

  ctx.fillStyle = accent;
  ctx.font = '700 24px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText((settings.universityName || 'UNIVERSITY OPERATIONS PORTAL').toUpperCase().slice(0, 44), headerTextX, pad + 102);

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 36px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText((settings.departmentName || 'Department Administration').slice(0, 38), headerTextX, pad + 146);

  ctx.fillStyle = '#64748B';
  ctx.font = '600 22px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('OFFICIAL REGISTRATION & VERIFICATION BADGE', headerTextX, pad + 180);

  // Status Indicator (right side)
  const statusColor =
    record.status === 'Verified' ? '#15803D' : record.status === 'Flagged' ? '#DC2626' : '#B45309';
  const statusBg =
    record.status === 'Verified' ? '#DCFCE7' : record.status === 'Flagged' ? '#FEE2E2' : '#FEF3C7';
  drawRoundedRectPath(ctx, width - pad - 224, pad + 76, 170, 52, 14);
  ctx.fillStyle = statusBg;
  ctx.fill();
  ctx.fillStyle = statusColor;
  ctx.font = '700 22px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(record.status.toUpperCase(), width - pad - 139, pad + 110);
  ctx.textAlign = 'left';

  // Divider
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad + 54, pad + 214);
  ctx.lineTo(width - pad - 54, pad + 214);
  ctx.stroke();

  // Event Banner Box
  drawRoundedRectPath(ctx, pad + 54, pad + 244, cardW - 108, 152, 22);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 34px "Plus Jakarta Sans", Arial, sans-serif';
  drawWrappedCanvasText(ctx, form.title, pad + 84, pad + 298, cardW - 168, 40, 2);

  const metaParts = [
    form.venue ? `Venue: ${form.venue}` : null,
    form.deadline ? `Date: ${form.deadline}` : null,
    `Issued: ${issueDate}`,
  ].filter(Boolean);
  ctx.fillStyle = '#475569';
  ctx.font = '500 22px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText(metaParts.join('  ·  ').slice(0, 74), pad + 84, pad + 368);

  // Two-column main pass body: Participant Info + QR Code
  const bodyY = pad + 428;
  const bodyH = 420;

  // Left participant card
  drawRoundedRectPath(ctx, pad + 54, bodyY, 610, bodyH, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.stroke();

  const primaryPhoto =
    (record.attachments || []).find((a) => a.kind === 'photo') || (record.attachments || [])[0];
  const photoImg = primaryPhoto?.dataUrl ? await loadCanvasImage(primaryPhoto.dataUrl) : null;

  let textStartX = pad + 86;
  if (photoImg) {
    ctx.save();
    drawRoundedRectPath(ctx, pad + 84, bodyY + 36, 150, 186, 18);
    ctx.clip();
    ctx.drawImage(photoImg, pad + 84, bodyY + 36, 150, 186);
    ctx.restore();
    drawRoundedRectPath(ctx, pad + 84, bodyY + 36, 150, 186, 18);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.stroke();
    textStartX = pad + 258;
  }

  ctx.fillStyle = '#64748B';
  ctx.font = '700 18px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('PARTICIPANT', textStartX, bodyY + 64);

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 36px "Plus Jakarta Sans", Arial, sans-serif';
  const afterNameY = drawWrappedCanvasText(
    ctx,
    participantName,
    textStartX,
    bodyY + 112,
    pad + 634 - textStartX,
    44,
    2
  );

  ctx.fillStyle = accent;
  ctx.font = '700 26px "JetBrains Mono", monospace';
  ctx.fillText(String(regNo).slice(0, 26), textStartX, Math.max(afterNameY + 14, bodyY + 186));

  // Verification Code Pill Box inside left card
  drawRoundedRectPath(ctx, pad + 84, bodyY + 258, 550, 124, 18);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = '700 18px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('VERIFICATION CODE', pad + 110, bodyY + 296);

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 30px "JetBrains Mono", monospace';
  ctx.fillText(verificationCode.slice(0, 28), pad + 110, bodyY + 344);

  // Right QR Code Card
  const qrCardX = pad + 688;
  const qrCardW = cardW - 54 - 688;
  drawRoundedRectPath(ctx, qrCardX, bodyY, qrCardW, bodyH, 24);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.stroke();

  const qrImg = await loadCanvasImage(qrDataUrl);
  if (qrImg) {
    const qrSize = 290;
    const qrX = qrCardX + (qrCardW - qrSize) / 2;
    drawRoundedRectPath(ctx, qrX - 14, bodyY + 32, qrSize + 28, qrSize + 28, 20);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.drawImage(qrImg, qrX, bodyY + 46, qrSize, qrSize);
  }
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 20px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SCAN TO VERIFY', qrCardX + qrCardW / 2, bodyY + 388);
  ctx.textAlign = 'left';

  // Submitted Details Grid (up to 6 fields cleanly arranged in 2 columns)
  const gridY = bodyY + bodyH + 38;
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 24px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('Recorded Submission Details', pad + 54, gridY);

  const previewFields = form.fields.slice(0, 6);
  const colW = (cardW - 108 - 24) / 2;
  previewFields.forEach((field, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const fx = pad + 54 + col * (colW + 24);
    const fy = gridY + 24 + row * 116;

    drawRoundedRectPath(ctx, fx, fy, colW, 98, 16);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '600 18px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText(field.label.slice(0, 34), fx + 22, fy + 34);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 23px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText((record.data[field.id] || '—').slice(0, 32), fx + 22, fy + 72);
  });

  // Clean, non-overflowing Footer (deduplicated institution label + measured width guard)
  const footerLineY = height - pad - 84;
  const footerTextY = height - pad - 42;
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad + 54, footerLineY);
  ctx.lineTo(width - pad - 54, footerLineY);
  ctx.stroke();

  const submittedLabel = `Submitted ${new Date(record.submittedAt).toLocaleDateString()}`;
  ctx.font = '600 19px "JetBrains Mono", monospace';
  const submittedWidth = ctx.measureText(submittedLabel).width;

  const innerFooterWidth = width - (pad + 54) * 2;
  const maxInstitutionWidth = Math.max(220, innerFooterWidth - submittedWidth - 36);
  const rawInstitution = formatPassInstitutionLabel(
    settings.departmentName,
    settings.universityName
  );

  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = '500 19px "Plus Jakarta Sans", Arial, sans-serif';
  const fittedInstitution = truncateTextToMaxWidth(
    rawInstitution,
    maxInstitutionWidth,
    (candidate) => ctx.measureText(candidate).width
  );
  if (fittedInstitution) {
    ctx.fillText(fittedInstitution, pad + 54, footerTextY);
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = '#475569';
  ctx.font = '600 19px "JetBrains Mono", monospace';
  ctx.fillText(submittedLabel, width - pad - 54, footerTextY);
  ctx.textAlign = 'left';

  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode PNG verification badge.'))),
      'image/png'
    );
  });

  const fileName = `${slugifyFileName(participantName)}_${slugifyFileName(regNo)}_verification_badge.png`;
  return { blob, dataUrl, fileName, verificationCode, verificationUrl };
}

export async function downloadEntryVerificationPng(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<{ fileName: string; dataUrl: string }> {
  const { blob, dataUrl, fileName } = await buildEntryVerificationPng(form, record, settings, origin);
  await saveOrShareBlob(blob, fileName, `${form.title} Verification Badge`);
  return { fileName, dataUrl };
}

export type VerificationBadgeZipFormat = 'both' | 'png' | 'pdf';

export interface BatchVerificationBadgeEntry {
  record: FormRecord;
  participantName: string;
  regNo: string;
  pngFileName: string;
  pdfFileName: string;
}

export interface BatchVerificationBadgesPlan {
  archiveFileName: string;
  entries: BatchVerificationBadgeEntry[];
}

/**
 * Pure deterministic planner for batch Verification Badge ZIP exports.
 * Assigns clean deduplicated PNG & PDF filenames for every participant and resolves the archive name.
 */
export function resolveBatchVerificationBadgesPlan(
  form: DeptForm,
  records: FormRecord[],
  format: VerificationBadgeZipFormat = 'both'
): BatchVerificationBadgesPlan {
  const usedBaseNames = new Set<string>();
  const entries: BatchVerificationBadgeEntry[] = records.map((record, idx) => {
    const participantName =
      record.data.fullName ||
      Object.values(record.data).find((v) => String(v || '').trim().length > 0) ||
      `Participant ${idx + 1}`;
    const regNo = record.data.regNo || record.id;
    const rawBase = `${slugifyFileName(participantName) || `participant_${idx + 1}`}_${slugifyFileName(regNo) || record.id}`;
    let uniqueBase = rawBase;
    let counter = 2;
    while (usedBaseNames.has(uniqueBase)) {
      uniqueBase = `${rawBase}_${counter}`;
      counter++;
    }
    usedBaseNames.add(uniqueBase);

    return {
      record,
      participantName,
      regNo,
      pngFileName: `${uniqueBase}_verification_badge.png`,
      pdfFileName: `${uniqueBase}_verification_pass.pdf`,
    };
  });

  const formSlug = slugifyFileName(form.title) || 'event';
  const suffix =
    format === 'png'
      ? 'verification_badges_png.zip'
      : format === 'pdf'
        ? 'verification_badges_pdf.zip'
        : 'verification_badges.zip';

  return {
    archiveFileName: `${formSlug}_batch_${entries.length}_${suffix}`,
    entries,
  };
}

/**
 * Generates Official Verification Badges (PNG, PDF, or both) for all target participants
 * and bundles them into a single downloadable ZIP archive.
 */
export async function downloadBatchVerificationBadgesZip(options: {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  format?: VerificationBadgeZipFormat;
  origin?: string;
  onProgress?: (completed: number, total: number, currentName: string) => void;
}): Promise<{ fileName: string; count: number; totalFiles: number }> {
  const { form, records, settings, format = 'both', origin, onProgress } = options;
  if (records.length === 0) {
    throw new Error('No participant records selected for verification badge export.');
  }

  const plan = resolveBatchVerificationBadgesPlan(form, records, format);
  const zip = new JSZip();
  let totalFiles = 0;

  for (let i = 0; i < plan.entries.length; i++) {
    const entry = plan.entries[i];
    onProgress?.(i, plan.entries.length, entry.participantName);

    if (format === 'png' || format === 'both') {
      const { blob } = await buildEntryVerificationPng(form, entry.record, settings, origin);
      const pngBytes = new Uint8Array(await blob.arrayBuffer());
      zip.file(entry.pngFileName, pngBytes, { binary: true });
      totalFiles++;
    }

    if (format === 'pdf' || format === 'both') {
      const { doc } = await buildEntryVerificationPdf(form, entry.record, settings, origin);
      const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
      zip.file(entry.pdfFileName, pdfBytes, { binary: true });
      totalFiles++;
    }

    onProgress?.(i + 1, plan.entries.length, entry.participantName);
  }

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  await saveOrShareBlob(
    zipBlob,
    plan.archiveFileName,
    `${form.title} — Verification Badges (ZIP)`
  );

  return {
    fileName: plan.archiveFileName,
    count: plan.entries.length,
    totalFiles,
  };
}




export interface ParticipantContactExportRow {
  name: string;
  phone: string;
  sourceLabel?: string;
}

/**
 * Exports participant names and phone numbers (preserving exact '+' and country codes)
 * as a clean UTF-8 CSV file for Tools -> Contacts.
 */
export function exportParticipantContactsToCsv(
  rows: ParticipantContactExportRow[],
  title = 'Participant Contacts'
): string {
  const headers = ['S.No', 'Participant Name', 'Phone Number'];
  const lines = [
    headers.map(formatCsvCellPreservingPhone).join(','),
    ...rows.map((row, idx) =>
      [
        String(idx + 1),
        row.name.trim(),
        preserveExactPhoneString(row.phone),
      ]
        .map(formatCsvCellPreservingPhone)
        .join(',')
    ),
  ];

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const fileName = `${slugifyFileName(title)}_${getDateStamp()}.csv`;
  void saveOrShareBlob(blob, fileName, `${title} CSV`);
  return fileName;
}

/**
 * Exports participant names and phone numbers as an Excel (.xlsx) workbook
 * with Phone Number column strictly forced to text format '@' to keep '+' intact.
 */
export function exportParticipantContactsToExcel(
  rows: ParticipantContactExportRow[],
  settings: DeptSettings,
  title = 'Participant Contacts'
): string {
  const wb = XLSX.utils.book_new();
  const headers = ['S.No', 'Participant Name', 'Phone Number'];
  const body = rows.map((row, idx) => [
    idx + 1,
    row.name.trim(),
    preserveExactPhoneString(row.phone),
  ]);

  const ws = XLSX.utils.aoa_to_sheet([headers, ...body]);
  enforceExactStringCellsInWorksheet(ws as Record<string, any>, new Set([2]));
  ws['!cols'] = [
    { wch: 8 },
    { wch: Math.min(Math.max(24, ...body.map((r) => String(r[1]).length + 4)), 46) },
    { wch: Math.min(Math.max(20, ...body.map((r) => String(r[2]).length + 4)), 28) },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Contacts');

  const metaSheet = XLSX.utils.aoa_to_sheet([
    ['Organization', settings.universityName],
    ['Department', settings.departmentName],
    ['Directory Scope', title],
    ['Total Contacts', rows.length],
    ['Generated On', new Date().toLocaleString()],
  ]);
  metaSheet['!cols'] = [{ wch: 24 }, { wch: 44 }];
  XLSX.utils.book_append_sheet(wb, metaSheet, 'Summary');

  const fileName = `${slugifyFileName(title)}_${getDateStamp()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

/**
 * Exports participant names and phone numbers as a clean official PDF directory.
 */
export async function exportParticipantContactsToPdf(
  rows: ParticipantContactExportRow[],
  settings: DeptSettings,
  title = 'Participant Contacts'
): Promise<string> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const accentRgb = hexToRgb(settings.accentColor);

  doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.rect(0, 0, pageWidth, 4, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(title, 14, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  const inst = formatPassInstitutionLabel(settings.departmentName, settings.universityName);
  if (inst) {
    doc.text(inst, 14, 21.5);
  }
  doc.text(`Total Contacts: ${rows.length}   |   Generated: ${new Date().toLocaleDateString()}`, 14, 26.5);

  autoTable(doc, {
    startY: 31,
    head: [['#', 'Participant Name', 'Phone Number']],
    body:
      rows.length > 0
        ? rows.map((row, idx) => [
            String(idx + 1),
            row.name.trim() || '—',
            preserveExactPhoneString(row.phone) || '—',
          ])
        : [['—', 'No participant contacts available', '—']],
    theme: 'grid',
    styles: {
      fontSize: 9,
      cellPadding: 3,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: accentRgb,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 16, halign: 'center' },
      1: { cellWidth: 108 },
      2: { cellWidth: 58 },
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    margin: { left: 14, right: 14, bottom: 22 },
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - 14, pageHeight - 10, { align: 'right' });
  }

  const fileName = `${slugifyFileName(title)}_${getDateStamp()}.pdf`;
  const blob = doc.output('blob');
  await saveOrShareBlob(blob, fileName, `${title} PDF`);
  return fileName;
}

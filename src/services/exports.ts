import * as XLSX from 'xlsx';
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
  settings: DeptSettings
): string {
  const wb = XLSX.utils.book_new();

  const headers = ['S.No', ...form.fields.map((f) => f.label), 'Status', 'Submitted At'];
  const rows = records.map((rec, idx) => [
    idx + 1,
    ...form.fields.map((f) => rec.data[f.id] ?? ''),
    rec.status,
    new Date(rec.submittedAt).toLocaleString(),
  ]);

  const dataSheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  dataSheet['!cols'] = headers.map((h, colIdx) => {
    const maxLen = Math.max(
      h.length,
      ...rows.map((r) => String(r[colIdx] ?? '').length)
    );
    return { wch: Math.min(Math.max(maxLen + 4, 12), 42) };
  });
  XLSX.utils.book_append_sheet(wb, dataSheet, 'Responses');

  const verifiedCount = records.filter((r) => r.status === 'Verified').length;
  const pendingCount = records.filter((r) => r.status === 'Pending').length;
  const flaggedCount = records.filter((r) => r.status === 'Flagged').length;
  const duplicates = detectDuplicateRecords(records).length;

  const summaryRows = [
    ['Organization / University', settings.universityName],
    ['Department / Unit', settings.departmentName],
    ['Tagline', settings.tagline || ''],
    ['Address', settings.address || ''],
    ['Form Title', form.title],
    ['Reference Prefix', settings.refPrefix],
    ['Generated On', new Date().toLocaleString()],
    ['Prepared By', `${settings.adminName} (${settings.adminTitle})`],
    [],
    ['Summary Metric', 'Count'],
    ['Total Submissions', records.length],
    ['Verified Records', verifiedCount],
    ['Pending Review', pendingCount],
    ['Flagged Records', flaggedCount],
    ['Detected Duplicate Groups', duplicates],
  ];
  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  summarySheet['!cols'] = [{ wch: 28 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Executive Summary');

  const fileName = `${slugifyFileName(form.title)}_${getDateStamp()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export function exportRecordsToCsv(form: DeptForm, records: FormRecord[]): string {
  const escapeCell = (val: string) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = ['S.No', ...form.fields.map((f) => f.label), 'Status', 'Submitted At'];
  const lines = [
    headers.map(escapeCell).join(','),
    ...records.map((rec, idx) =>
      [
        String(idx + 1),
        ...form.fields.map((f) => rec.data[f.id] ?? ''),
        rec.status,
        new Date(rec.submittedAt).toISOString(),
      ]
        .map(escapeCell)
        .join(',')
    ),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const fileName = `${slugifyFileName(form.title)}_${getDateStamp()}.csv`;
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

  // Summary Stats Strip
  const verified = records.filter((r) => r.status === 'Verified').length;
  const pending = records.filter((r) => r.status === 'Pending').length;
  const flagged = records.filter((r) => r.status === 'Flagged').length;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 48, pageWidth - 28, 12, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Total Submissions: ${records.length}     |     Verified: ${verified}     |     Pending: ${pending}     |     Flagged: ${flagged}`,
    19,
    55.5
  );

  // Structured Data Table
  const head = [['#', ...form.fields.map((f) => f.label), 'Status']];
  const body = records.map((rec, idx) => [
    String(idx + 1),
    ...form.fields.map((f) => rec.data[f.id] || '—'),
    rec.status,
  ]);

  autoTable(doc, {
    startY: 64,
    head,
    body: body.length > 0 ? body : [['—', 'No records available', ...form.fields.slice(1).map(() => ''), '—']],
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

  // Page footer numbers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${settings.departmentName} · Ref ${refNo} · Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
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

  const tableRows: string[][] = form.fields.map((f) => [f.label, record.data[f.id] || '—']);
  if (record.notes?.trim()) {
    tableRows.push(['Departmental Admin Note', record.notes.trim()]);
  }
  tableRows.push(['Verification Status', record.status]);
  tableRows.push(['Verification URL', verificationUrl]);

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

  // Page footer on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${settings.departmentName}, ${settings.universityName} · ${verificationCode} · Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 15,
      { align: 'center' }
    );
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


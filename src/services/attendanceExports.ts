import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  computeAttendanceStats,
  extractParticipantRegNo,
  getRecordAttendance,
  isLinkedGoogleForm,
  type AttendanceMethod,
  type AttendanceStatus,
} from '../utils/attendanceEngine';
import {
  extractParticipantName,
  extractRecordEmail,
  extractRecordPhone,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { saveOrShareBlob } from '../utils/mobileFileShare';
import { drawPdfStudioFooter } from '../utils/documentFooter';
import {
  enforceExactStringCellsInWorksheet,
  preserveExactPhoneString,
} from '../utils/phoneFormat';
import {
  formatPassInstitutionLabel,
  isExcludedVerifiedExportColumn,
  truncateTextToMaxWidth,
} from '../utils/passFooterFormat';
import {
  ATTENDANCE_PDF_PALETTE,
  formatAttendanceDepartmentSubtitle,
} from '../utils/attendancePdfTheme';

export interface AttendanceExportRow {
  index: number;
  recordId: string;
  name: string;
  regNo: string;
  email: string;
  phone: string;
  status: AttendanceStatus;
  methodLabel: string;
  method?: AttendanceMethod;
  checkedInAtLabel: string;
  checkedInAtIso: string;
  verificationCode: string;
  recordStatus: string;
  extraFields: Record<string, string>;
}

function slugifyFileName(text: string): string {
  return String(text || 'event')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
}

function getDateStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatCheckInTime(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '—';
  }
}

function formatCheckInDateTime(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

async function loadImageAsDataUrl(src?: string): Promise<string | null> {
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

/**
 * Pure row normalizer for both PDF and Excel attendance sheet exports.
 */
export function buildAttendanceExportRows(
  form: DeptForm,
  records: FormRecord[],
  refPrefix = 'ORG/2026'
): AttendanceExportRow[] {
  const corePattern = /\b(full\s*name|participant\s*name|student\s*name|name|reg|registration|roll|e-?mail|phone|whatsapp|mobile|cell|contact)\b/i;

  return records.map((rec, idx) => {
    const att = getRecordAttendance(rec);
    const extraFields: Record<string, string> = {};
    for (const f of form.fields || []) {
      if (
        !corePattern.test(`${f.id} ${f.label}`) &&
        !isExcludedVerifiedExportColumn(f.label)
      ) {
        extraFields[f.label] = (rec.data[f.id] ?? '').trim();
      }
    }

    const rawPhone = extractRecordPhone(rec, form);
    return {
      index: idx + 1,
      recordId: rec.id,
      name: extractParticipantName(rec, form),
      regNo: extractParticipantRegNo(rec, form) || '—',
      email: extractRecordEmail(rec) || '—',
      phone: rawPhone ? preserveExactPhoneString(rawPhone) : '—',
      status: att.status,
      method: att.method,
      methodLabel:
        att.status === 'Present'
          ? att.method === 'qr'
            ? 'QR Scan'
            : 'Manual'
          : '—',
      checkedInAtLabel: att.status === 'Present' ? formatCheckInDateTime(att.checkedInAt) : '—',
      checkedInAtIso: att.checkedInAt || '',
      verificationCode: getRecordVerificationCode(rec, refPrefix),
      recordStatus: rec.status,
      extraFields,
    };
  });
}

/**
 * Builds a structured multi-sheet Excel Workbook (.xlsx) containing:
 * 1. Attendance Sheet (all participants + custom form columns + auto-filter)
 * 2. Present Only (sorted by check-in time)
 * 3. Absent Only (for quick follow-up)
 * 4. Executive Summary (stats, QR vs Manual breakdown, institutional metadata)
 */
export function buildAttendanceExcelWorkbook(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): { workbook: XLSX.WorkBook; fileName: string } {
  const wb = XLSX.utils.book_new();
  const rows = buildAttendanceExportRows(form, records, settings.refPrefix);
  const stats = computeAttendanceStats(records);
  const qrCount = rows.filter((r) => r.status === 'Present' && r.method === 'qr').length;
  const manualCount = rows.filter((r) => r.status === 'Present' && r.method === 'manual').length;

  // Identify extra form columns beyond standard participant fields
  const extraColLabels: string[] = [];
  if (rows.length > 0) {
    for (const key of Object.keys(rows[0].extraFields)) {
      extraColLabels.push(key);
    }
  }

  const baseHeaders = [
    'S.No',
    'Participant Name',
    'Registration / ID No.',
    'Phone / WhatsApp',
    'Email Address',
    'Attendance Status',
    'Check-In Method',
    'Check-In Time',
    'Verification Code',
    ...extraColLabels,
  ];

  const toSheetRows = (subset: AttendanceExportRow[]) =>
    subset.map((r, i) => [
      i + 1,
      r.name,
      r.regNo,
      r.phone,
      r.email,
      r.status,
      r.methodLabel,
      r.checkedInAtLabel,
      r.verificationCode,
      ...extraColLabels.map((lbl) => r.extraFields[lbl] || '—'),
    ]);

  const applySheetFormatting = (sheet: XLSX.WorkSheet, headers: string[], bodyRows: Array<Array<string | number>>) => {
    enforceExactStringCellsInWorksheet(sheet, headers);
    sheet['!cols'] = headers.map((h, colIdx) => {
      const maxLen = Math.max(
        h.length,
        ...bodyRows.map((row) => String(row[colIdx] ?? '').length)
      );
      return { wch: Math.min(Math.max(maxLen + 4, 10), 40) };
    });
    if (bodyRows.length > 0) {
      const lastCol = XLSX.utils.encode_col(headers.length - 1);
      sheet['!autofilter'] = { ref: `A1:${lastCol}${bodyRows.length + 1}` };
    }
  };

  // Sheet 1: Complete Attendance Register
  const allBody = toSheetRows(rows);
  const allSheet = XLSX.utils.aoa_to_sheet([baseHeaders, ...allBody]);
  applySheetFormatting(allSheet, baseHeaders, allBody);
  XLSX.utils.book_append_sheet(wb, allSheet, 'Attendance Sheet');

  // Sheet 2: Present Only
  const presentRows = rows
    .filter((r) => r.status === 'Present')
    .sort((a, b) => a.checkedInAtIso.localeCompare(b.checkedInAtIso));
  const presentBody = toSheetRows(presentRows);
  const presentSheet = XLSX.utils.aoa_to_sheet([baseHeaders, ...presentBody]);
  applySheetFormatting(presentSheet, baseHeaders, presentBody);
  XLSX.utils.book_append_sheet(wb, presentSheet, 'Present Only');

  // Sheet 3: Absent Only
  const absentRows = rows.filter((r) => r.status === 'Absent');
  const absentBody = toSheetRows(absentRows);
  const absentSheet = XLSX.utils.aoa_to_sheet([baseHeaders, ...absentBody]);
  applySheetFormatting(absentSheet, baseHeaders, absentBody);
  XLSX.utils.book_append_sheet(wb, absentSheet, 'Absent Only');

  // Sheet 4: Summary & Metadata
  const summaryData: Array<Array<string | number>> = [
    ['OFFICIAL ATTENDANCE SUMMARY REPORT', ''],
    ['Organization / University', settings.universityName],
    ['Department / Unit', settings.departmentName],
    ['Event / Form Title', form.title],
    ['Form Source', isLinkedGoogleForm(form) ? 'Google Form Linked' : 'Department Form'],
    ['Venue', form.venue || '—'],
    ['Category', form.category || 'General'],
    ['Prepared By', `${settings.adminName} (${settings.adminTitle})`],
    ['Generated On', new Date().toLocaleString()],
    [],
    ['Attendance Metric', 'Value'],
    ['Total Registered Participants', stats.total],
    ['Present', stats.present],
    ['Absent', stats.absent],
    ['Attendance Rate', `${stats.rate}%`],
    ['Checked In via QR Scanner', qrCount],
    ['Checked In Manually', manualCount],
  ];
  const summarySheet = XLSX.utils.aoa_to_sheet(summaryData);
  summarySheet['!cols'] = [{ wch: 30 }, { wch: 46 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

  const fileName = `${slugifyFileName(form.title)}_attendance_${getDateStamp()}.xlsx`;
  return { workbook: wb, fileName };
}

export async function downloadAttendanceSheetExcel(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<string> {
  const { workbook, fileName } = buildAttendanceExcelWorkbook(form, records, settings);
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  await saveOrShareBlob(blob, fileName, `${form.title} — Attendance Excel Sheet`);
  return fileName;
}

/**
 * Generates an executive-grade institutional Portrait A4 PDF Attendance Sheet
 * styled in Deep Heritage Forest Emerald, Burnished Antique Gold, and Archival Ivory.
 */
export async function buildAttendanceSheetPdf(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<{ doc: jsPDF; fileName: string }> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182mm
  const P = ATTENDANCE_PDF_PALETTE;

  const fitText = (text: string, maxWidth: number): string =>
    truncateTextToMaxWidth(text, maxWidth, (candidate) => doc.getTextWidth(candidate));

  const rows = buildAttendanceExportRows(form, records, settings.refPrefix);
  const stats = computeAttendanceStats(records);
  const qrCount = rows.filter((r) => r.status === 'Present' && r.method === 'qr').length;
  const manualCount = rows.filter((r) => r.status === 'Present' && r.method === 'manual').length;

  const dateLabel = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timeLabel = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const refNo = `${settings.refPrefix || 'ORG'}/ATT-${String(records.length).padStart(3, '0')}`;

  // =========================================================================
  // 1. SIGNATURE INSTITUTIONAL HERO HEADER BAND (Forest Emerald + Gold)
  // =========================================================================
  const heroHeight = 32;
  const rightPanelW = 66;
  const rightPanelX = pageWidth - rightPanelW;

  doc.setFillColor(...P.forestDeep);
  doc.rect(0, 0, pageWidth, heroHeight, 'F');

  doc.setFillColor(...P.forestMid);
  doc.rect(rightPanelX, 0, rightPanelW, heroHeight, 'F');

  doc.setDrawColor(...P.goldAccent);
  doc.setLineWidth(0.45);
  doc.line(rightPanelX, 5.2, rightPanelX, heroHeight - 5.2);

  doc.setFillColor(...P.goldAccent);
  doc.rect(0, heroHeight, pageWidth, 1.3, 'F');

  // Load Institution / Department Crest Logo without any white square background
  const logoSrc =
    settings.universityLogoDataUrl ||
    settings.logoDataUrl ||
    '/assets/aistudio/small_logo_3a03b7a5.png';
  const logoData = await loadImageAsDataUrl(logoSrc);
  let headerTextX = marginX;
  if (logoData) {
    try {
      const format = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      const logoSize = 21;
      const logoY = (heroHeight - logoSize) / 2;
      doc.addImage(logoData, format, marginX, logoY, logoSize, logoSize);
      doc.setDrawColor(...P.goldChampagne);
      doc.setLineWidth(0.32);
      doc.circle(marginX + logoSize / 2, logoY + logoSize / 2, logoSize / 2 + 0.35, 'S');
      headerTextX = marginX + logoSize + 4.5;
    } catch {
      headerTextX = marginX;
    }
  }

  const maxLeftW = Math.max(60, rightPanelX - headerTextX - 5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.1);
  doc.setTextColor(...P.goldChampagne);
  doc.text('OFFICIAL ATTENDANCE REGISTER', headerTextX, 10.6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.2);
  doc.setTextColor(...P.paperWhite);
  doc.text(fitText(settings.universityName || 'University Workspace', maxLeftW), headerTextX, 17.4);

  const deptSubtitle = formatAttendanceDepartmentSubtitle(
    settings.universityName,
    settings.departmentName,
    settings.tagline
  );
  if (deptSubtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(...P.headerSubtleText);
    doc.text(fitText(deptSubtitle, maxLeftW), headerTextX, 23.4);
  }

  if (settings.address) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...P.headerAddressText);
    doc.text(fitText(settings.address, maxLeftW), headerTextX, 28);
  }

  // Right: Document Badge & Reference
  const maxRightW = rightPanelW - marginX - 5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(...P.goldChampagne);
  doc.text('ATTENDANCE SHEET', pageWidth - marginX, 12.2, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...P.paperWhite);
  doc.text(fitText(`Ref: ${refNo}`, maxRightW), pageWidth - marginX, 18.2, { align: 'right' });
  doc.setTextColor(...P.headerSubtleText);
  doc.text(fitText(`${dateLabel}, ${timeLabel}`, maxRightW), pageWidth - marginX, 23.8, {
    align: 'right',
  });

  // =========================================================================
  // 2. EVENT METADATA CARD (Archival Ivory, zero thick left bar)
  // =========================================================================
  let cursorY = heroHeight + 5.5;

  doc.setFillColor(...P.ivorySurface);
  doc.setDrawColor(...P.stoneBorder);
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, cursorY, contentWidth, 21, 2.5, 2.5, 'FD');

  doc.setFillColor(...P.forestDeep);
  doc.rect(marginX + 2.5, cursorY + 0.3, contentWidth - 5, 0.9, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.2);
  doc.setTextColor(...P.inkPrimary);
  doc.text(fitText(form.title, contentWidth - 10), marginX + 5, cursorY + 7.8);

  const sourceLabel = isLinkedGoogleForm(form) ? 'Google Form Linked' : 'Department Form';
  const line2Parts = [
    form.venue ? `Venue: ${form.venue}` : null,
    form.category ? `Category: ${form.category}` : null,
    `Source: ${sourceLabel}`,
  ].filter(Boolean);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.1);
  doc.setTextColor(...P.inkSecondary);
  doc.text(fitText(line2Parts.join('  ·  '), contentWidth - 10), marginX + 5, cursorY + 13.8);

  doc.setFontSize(7.5);
  doc.setTextColor(...P.inkMuted);
  doc.text(
    fitText(
      `Coordinator: ${settings.adminName}${settings.adminTitle ? ` (${settings.adminTitle})` : ''}`,
      contentWidth - 10
    ),
    marginX + 5,
    cursorY + 18.5
  );

  // =========================================================================
  // 3. FOUR EXECUTIVE KPI METRIC CARDS + ATTENDANCE PROGRESS TRACK
  // =========================================================================
  cursorY += 25;
  const cardGap = 3.5;
  const cardWidth = (contentWidth - cardGap * 3) / 4;
  const cardHeight = 19.5;

  const kpiCards: Array<{
    label: string;
    value: string;
    sub: string;
    bg: [number, number, number];
    border: [number, number, number];
    stripe: [number, number, number];
    valueColor: [number, number, number];
  }> = [
    {
      label: 'TOTAL REGISTERED',
      value: String(stats.total),
      sub: 'All Participants',
      bg: P.paperWhite,
      border: P.stoneBorder,
      stripe: P.forestDeep,
      valueColor: P.inkPrimary,
    },
    {
      label: 'PRESENT',
      value: String(stats.present),
      sub: 'Checked In',
      bg: P.presentBg,
      border: P.presentBorder,
      stripe: P.forestAccent,
      valueColor: P.presentText,
    },
    {
      label: 'ABSENT',
      value: String(stats.absent),
      sub: 'Not Checked In',
      bg: P.absentCardBg,
      border: P.absentCardBorder,
      stripe: P.absentCardAccent,
      valueColor: P.absentCardValue,
    },
    {
      label: 'ATTENDANCE RATE',
      value: `${stats.rate}%`,
      sub: `QR: ${qrCount} · Manual: ${manualCount}`,
      bg: P.ivorySurface,
      border: P.stoneBorder,
      stripe: P.goldAccent,
      valueColor: P.forestDeep,
    },
  ];

  kpiCards.forEach((card, idx) => {
    const x = marginX + idx * (cardWidth + cardGap);
    doc.setFillColor(...card.bg);
    doc.setDrawColor(...card.border);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cursorY, cardWidth, cardHeight, 2.2, 2.2, 'FD');

    doc.setFillColor(...card.stripe);
    doc.rect(x + 2, cursorY + 0.3, cardWidth - 4, 1.05, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...P.inkMuted);
    doc.text(card.label, x + 3.5, cursorY + 5.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14.8);
    doc.setTextColor(...card.valueColor);
    doc.text(card.value, x + 3.5, cursorY + 13.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.7);
    doc.setTextColor(...P.inkSecondary);
    doc.text(fitText(card.sub, cardWidth - 7), x + 3.5, cursorY + 17.5);
  });

  // Sleek Visual Progress Bar directly below KPI cards
  cursorY += cardHeight + 3.8;
  const barTrackWidth = contentWidth;
  doc.setFillColor(...P.stoneBorder);
  doc.roundedRect(marginX, cursorY, barTrackWidth, 2.8, 1.4, 1.4, 'F');
  if (stats.rate > 0) {
    const fillW = Math.max(4, (barTrackWidth * stats.rate) / 100);
    doc.setFillColor(...P.forestAccent);
    doc.roundedRect(marginX, cursorY, fillW, 2.8, 1.4, 1.4, 'F');
  }

  cursorY += 7;

  // =========================================================================
  // 4. COLOR-CODED PARTICIPANT ATTENDANCE TABLE
  // =========================================================================
  const tableHead = [['#', 'PARTICIPANT NAME', 'REG / ID NO.', 'CONTACT DETAILS', 'CHECK-IN', 'STATUS']];
  const tableBody =
    rows.length > 0
      ? rows.map((r) => {
          const contactLines = [
            r.phone !== '—' ? r.phone : '',
            r.email !== '—' ? r.email : '',
          ]
            .filter(Boolean)
            .join('\n');

          const checkInCell =
            r.status === 'Present'
              ? `${r.methodLabel}\n${formatCheckInTime(r.checkedInAtIso)}`
              : '—';

          return [
            String(r.index),
            r.name,
            r.regNo !== '—' ? r.regNo : r.verificationCode,
            contactLines || '—',
            checkInCell,
            r.status.toUpperCase(),
          ];
        })
      : [['—', 'No participants registered for this form yet.', '—', '—', '—', '—']];

  autoTable(doc, {
    startY: cursorY,
    margin: { left: marginX, right: marginX, top: 20, bottom: 20 },
    head: tableHead,
    body: tableBody,
    theme: 'grid',
    rowPageBreak: 'avoid',
    styles: {
      font: 'helvetica',
      fontSize: 8.1,
      cellPadding: { top: 3.1, right: 2.8, bottom: 3.1, left: 2.8 },
      textColor: P.inkPrimary,
      lineColor: P.stoneBorder,
      lineWidth: 0.2,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: P.forestDeep,
      textColor: P.paperWhite,
      fontStyle: 'bold',
      fontSize: 7.4,
      cellPadding: { top: 3.5, right: 2.8, bottom: 3.7, left: 2.8 },
      lineColor: P.forestDeep,
    },
    alternateRowStyles: {
      fillColor: P.ivorySurface,
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold', textColor: P.inkMuted },
      1: { cellWidth: 42, fontStyle: 'bold', textColor: P.inkPrimary },
      2: { cellWidth: 28, font: 'courier', fontSize: 7.6, textColor: P.inkPrimary },
      3: { cellWidth: 50, fontSize: 7.5, textColor: P.inkSecondary },
      4: { cellWidth: 26, halign: 'center', fontSize: 7.5 },
      5: { cellWidth: 26, halign: 'center', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'head' && [0, 4, 5].includes(data.column.index)) {
        data.cell.styles.halign = 'center';
      }
      if (data.section === 'body' && data.column.index === 5 && rows.length > 0) {
        data.cell.text = [''];
      }
      if (data.section === 'body' && data.column.index === 4 && rows.length > 0) {
        const raw = String(data.cell.raw || '');
        if (raw.startsWith('QR Scan') || raw.startsWith('Manual')) {
          data.cell.styles.textColor = P.forestAccent;
          data.cell.styles.fontStyle = 'bold';
        } else {
          data.cell.styles.textColor = P.inkMuted;
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'head') {
        doc.setDrawColor(...P.goldAccent);
        doc.setLineWidth(0.55);
        doc.line(
          data.cell.x,
          data.cell.y + data.cell.height,
          data.cell.x + data.cell.width,
          data.cell.y + data.cell.height
        );
      }

      if (data.section === 'body' && data.column.index === 5 && rows.length > 0) {
        const statusText = String(data.cell.raw || '').toUpperCase();
        const isPresent = statusText === 'PRESENT';
        const pillW = 21;
        const pillH = 5.2;
        const px = data.cell.x + (data.cell.width - pillW) / 2;
        const py = data.cell.y + (data.cell.height - pillH) / 2;
        const centerY = py + pillH / 2;

        doc.setFillColor(...(isPresent ? P.presentBg : P.absentBg));
        doc.setDrawColor(...(isPresent ? P.presentBorder : P.absentBorder));
        doc.setLineWidth(0.25);
        doc.roundedRect(px, py, pillW, pillH, 2.6, 2.6, 'FD');

        doc.setFillColor(...(isPresent ? P.presentDot : P.absentDot));
        doc.circle(px + 3.0, centerY, 0.78, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(...(isPresent ? P.presentText : P.absentText));
        doc.text(isPresent ? 'PRESENT' : 'ABSENT', px + pillW / 2 + 1.1, centerY + 0.12, {
          align: 'center',
          baseline: 'middle',
        });
      }
    },
    didDrawPage: (data) => {
      if (data.pageNumber > 1) {
        doc.setFillColor(...P.forestDeep);
        doc.rect(0, 0, pageWidth, 11.5, 'F');
        doc.setFillColor(...P.goldAccent);
        doc.rect(0, 11.5, pageWidth, 0.9, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.3);
        doc.setTextColor(...P.paperWhite);
        doc.text(fitText(`${form.title} — Attendance Sheet`, 110), marginX, 7.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.3);
        doc.setTextColor(...P.goldChampagne);
        doc.text(
          fitText(`${formatPassInstitutionLabel(settings.departmentName, settings.universityName)} · ${dateLabel}`, 68),
          pageWidth - marginX,
          7.5,
          { align: 'right' }
        );
      }
    },
  });

  // =========================================================================
  // 5. CONSISTENT PAGE FOOTERS ACROSS ALL PAGES
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(...P.stoneBorder);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 14.5, pageWidth - marginX, pageHeight - 14.5);

    const instLabel = formatPassInstitutionLabel(
      settings.departmentName,
      settings.universityName
    );
    const pageLabel = `Page ${p} of ${totalPages}`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    const pageLabelW = doc.getTextWidth(pageLabel);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...P.inkMuted);
    const footerLeftMaxW = Math.max(40, contentWidth - pageLabelW - 8);
    const leftFooter = fitText(`${instLabel} · Official Attendance Register`, footerLeftMaxW);
    doc.text(leftFooter, marginX, pageHeight - 10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...P.inkSecondary);
    doc.text(pageLabel, pageWidth - marginX, pageHeight - 10, {
      align: 'right',
    });
    drawPdfStudioFooter(doc, pageWidth, pageHeight - 5, { fontSize: 6.5 });
  }

  const fileName = `${slugifyFileName(form.title)}_attendance_${getDateStamp()}.pdf`;
  return { doc, fileName };
}

export async function downloadAttendanceSheetPdf(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<string> {
  const { doc, fileName } = await buildAttendanceSheetPdf(form, records, settings);
  const pdfBlob = doc.output('blob');
  await saveOrShareBlob(pdfBlob, fileName, `${form.title} — Official Attendance Sheet PDF`);
  return fileName;
}

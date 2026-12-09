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

function hexToRgb(hex: string): [number, number, number] {
  const clean = String(hex || '').replace('#', '').trim();
  if (clean.length !== 6) return [27, 59, 140];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [27, 59, 140];
  return [r, g, b];
}

function mixWithWhite(rgb: [number, number, number], ratio: number): [number, number, number] {
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * ratio),
    Math.round(rgb[1] + (255 - rgb[1]) * ratio),
    Math.round(rgb[2] + (255 - rgb[2]) * ratio),
  ];
}

function darkenRgb(rgb: [number, number, number], factor = 0.25): [number, number, number] {
  return [
    Math.max(0, Math.round(rgb[0] * (1 - factor))),
    Math.max(0, Math.round(rgb[1] * (1 - factor))),
    Math.max(0, Math.round(rgb[2] * (1 - factor))),
  ];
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
 * Generates an executive-grade, beautifully designed institutional PDF Attendance Sheet
 * with branded hero letterhead, embedded crest logo, 4 KPI metric cards, visual attendance
 * progress bar, color-coded Present/Absent status badges, running headers/footers,
 * and an official verification sign-off block.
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

  const brandRgb = hexToRgb(settings.accentColor || '#1B3B8C');
  const brandDark = darkenRgb(brandRgb, 0.24);
  const brandTint = mixWithWhite(brandRgb, 0.91);
  const brandBorder = mixWithWhite(brandRgb, 0.72);
  const emeraldRgb: [number, number, number] = [5, 150, 105];
  const emeraldSoft: [number, number, number] = [236, 253, 245];
  const emeraldBorder: [number, number, number] = [167, 243, 208];
  const emeraldDark: [number, number, number] = [6, 95, 70];
  const roseSoft: [number, number, number] = [254, 242, 242];
  const roseBorder: [number, number, number] = [254, 202, 202];
  const roseDark: [number, number, number] = [153, 27, 27];
  const amberRgb: [number, number, number] = [217, 119, 6];
  const amberSoft: [number, number, number] = [255, 251, 235];
  const amberBorder: [number, number, number] = [253, 230, 138];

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
  // 1. SIGNATURE INSTITUTIONAL HERO HEADER BAND
  // =========================================================================
  const heroHeight = 34;
  doc.setFillColor(brandDark[0], brandDark[1], brandDark[2]);
  doc.rect(0, 0, pageWidth, heroHeight, 'F');

  // Subtle geometric accent ribbon on right side of hero band
  doc.setFillColor(brandRgb[0], brandRgb[1], brandRgb[2]);
  doc.triangle(pageWidth - 78, 0, pageWidth, 0, pageWidth, heroHeight, 'F');

  // Crisp emerald highlight rule directly under hero band
  doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
  doc.rect(0, heroHeight, pageWidth, 1.8, 'F');

  // Load Institution / Department Crest Logo
  const logoSrc = settings.logoDataUrl || settings.universityLogoDataUrl;
  const logoData = await loadImageAsDataUrl(logoSrc);
  let headerTextX = marginX;
  if (logoData) {
    try {
      const format = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(marginX, 6.5, 21, 21, 3.5, 3.5, 'F');
      doc.addImage(logoData, format, marginX + 2, 8.5, 17, 17);
      headerTextX = marginX + 26;
    } catch {
      headerTextX = marginX;
    }
  }

  // Left: Institution & Department Letterhead
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(219, 234, 254);
  doc.text((settings.universityName || 'University Workspace').toUpperCase().slice(0, 62), headerTextX, 12.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(255, 255, 255);
  doc.text((settings.departmentName || 'Department Administration').slice(0, 46), headerTextX, 19.2);

  const subMeta = [settings.tagline, settings.address].filter(Boolean).join(' · ');
  if (subMeta) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(203, 213, 225);
    doc.text(subMeta.slice(0, 68), headerTextX, 25.2);
  }

  // Right: Document Badge & Reference
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(255, 255, 255);
  doc.text('ATTENDANCE SHEET', pageWidth - marginX, 13, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(226, 232, 240);
  doc.text(`Ref: ${refNo}`, pageWidth - marginX, 19, { align: 'right' });
  doc.text(`Generated: ${dateLabel}, ${timeLabel}`, pageWidth - marginX, 24.5, { align: 'right' });

  // =========================================================================
  // 2. EVENT METADATA CARD
  // =========================================================================
  let cursorY = heroHeight + 7;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.35);
  doc.roundedRect(marginX, cursorY, contentWidth, 21, 3, 3, 'FD');

  // Left vertical accent stripe inside event card
  doc.setFillColor(brandRgb[0], brandRgb[1], brandRgb[2]);
  doc.roundedRect(marginX, cursorY, 2.2, 21, 1, 1, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(15, 23, 42);
  doc.text(form.title.slice(0, 68), marginX + 6.5, cursorY + 8);

  const sourceLabel = isLinkedGoogleForm(form) ? 'Google Form Linked' : 'Department Form';
  const line2Parts = [
    form.venue ? `Venue: ${form.venue}` : null,
    form.category ? `Category: ${form.category}` : null,
    `Source: ${sourceLabel}`,
  ].filter(Boolean);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  doc.text(line2Parts.join('   |   ').slice(0, 105), marginX + 6.5, cursorY + 14.5);

  doc.setFontSize(7.6);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Coordinator: ${settings.adminName}${settings.adminTitle ? ` (${settings.adminTitle})` : ''}`,
    marginX + 6.5,
    cursorY + 19
  );

  // =========================================================================
  // 3. FOUR EXECUTIVE KPI METRIC CARDS + ATTENDANCE PROGRESS TRACK
  // =========================================================================
  cursorY += 25.5;
  const cardGap = 3.5;
  const cardWidth = (contentWidth - cardGap * 3) / 4;
  const cardHeight = 20;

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
      bg: [255, 255, 255],
      border: brandBorder,
      stripe: brandRgb,
      valueColor: [15, 23, 42],
    },
    {
      label: 'PRESENT',
      value: String(stats.present),
      sub: 'Checked In',
      bg: emeraldSoft,
      border: emeraldBorder,
      stripe: emeraldRgb,
      valueColor: emeraldDark,
    },
    {
      label: 'ABSENT',
      value: String(stats.absent),
      sub: 'Not Checked In',
      bg: amberSoft,
      border: amberBorder,
      stripe: amberRgb,
      valueColor: [146, 64, 14],
    },
    {
      label: 'ATTENDANCE RATE',
      value: `${stats.rate}%`,
      sub: `QR: ${qrCount} · Manual: ${manualCount}`,
      bg: brandTint,
      border: brandBorder,
      stripe: brandDark,
      valueColor: brandDark,
    },
  ];

  kpiCards.forEach((card, idx) => {
    const x = marginX + idx * (cardWidth + cardGap);
    doc.setFillColor(card.bg[0], card.bg[1], card.bg[2]);
    doc.setDrawColor(card.border[0], card.border[1], card.border[2]);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, cursorY, cardWidth, cardHeight, 2.5, 2.5, 'FD');

    // Top accent bar inside each KPI card
    doc.setFillColor(card.stripe[0], card.stripe[1], card.stripe[2]);
    doc.rect(x + 2, cursorY + 0.3, cardWidth - 4, 1.3, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, x + 3.5, cursorY + 6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(card.valueColor[0], card.valueColor[1], card.valueColor[2]);
    doc.text(card.value, x + 3.5, cursorY + 13.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(card.sub, x + 3.5, cursorY + 18);
  });

  // Sleek Visual Progress Bar directly below KPI cards
  cursorY += cardHeight + 4;
  const barTrackWidth = contentWidth;
  doc.setFillColor(226, 232, 240);
  doc.roundedRect(marginX, cursorY, barTrackWidth, 3.2, 1.6, 1.6, 'F');
  if (stats.rate > 0) {
    const fillW = Math.max(4, (barTrackWidth * stats.rate) / 100);
    doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
    doc.roundedRect(marginX, cursorY, fillW, 3.2, 1.6, 1.6, 'F');
  }

  cursorY += 7.5;

  // =========================================================================
  // 4. BEAUTIFUL COLOR-CODED PARTICIPANT ATTENDANCE TABLE
  // =========================================================================
  const tableHead = [['#', 'Participant Name', 'Reg / ID No.', 'Contact Details', 'Check-In', 'Status']];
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
    styles: {
      font: 'helvetica',
      fontSize: 8.2,
      cellPadding: { top: 3.2, right: 3, bottom: 3.2, left: 3 },
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.22,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: brandDark,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8,
      cellPadding: { top: 3.5, right: 3, bottom: 3.5, left: 3 },
      lineColor: brandDark,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold', textColor: [100, 116, 139] },
      1: { cellWidth: 42, fontStyle: 'bold', textColor: [15, 23, 42] },
      2: { cellWidth: 28, font: 'courier', fontSize: 7.7 },
      3: { cellWidth: 50, fontSize: 7.5, textColor: [71, 85, 105] },
      4: { cellWidth: 26, halign: 'center', fontSize: 7.6 },
      5: { cellWidth: 26, halign: 'center', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      // Suppress raw status text so we can draw crisp rounded pill badges in didDrawCell
      if (data.section === 'body' && data.column.index === 5 && rows.length > 0) {
        data.cell.text = [''];
      }
      if (data.section === 'body' && data.column.index === 4 && rows.length > 0) {
        const raw = String(data.cell.raw || '');
        if (raw.startsWith('QR Scan') || raw.startsWith('Manual')) {
          data.cell.styles.textColor = emeraldDark;
        } else {
          data.cell.styles.textColor = [148, 163, 184];
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 5 && rows.length > 0) {
        const statusText = String(data.cell.raw || '').toUpperCase();
        const isPresent = statusText === 'PRESENT';
        const pillW = 20.5;
        const pillH = 5.6;
        const px = data.cell.x + (data.cell.width - pillW) / 2;
        const py = data.cell.y + (data.cell.height - pillH) / 2;

        if (isPresent) {
          doc.setFillColor(emeraldSoft[0], emeraldSoft[1], emeraldSoft[2]);
          doc.setDrawColor(emeraldBorder[0], emeraldBorder[1], emeraldBorder[2]);
        } else {
          doc.setFillColor(roseSoft[0], roseSoft[1], roseSoft[2]);
          doc.setDrawColor(roseBorder[0], roseBorder[1], roseBorder[2]);
        }
        doc.setLineWidth(0.25);
        doc.roundedRect(px, py, pillW, pillH, 2.8, 2.8, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        if (isPresent) {
          doc.setTextColor(emeraldDark[0], emeraldDark[1], emeraldDark[2]);
        } else {
          doc.setTextColor(roseDark[0], roseDark[1], roseDark[2]);
        }
        doc.text(isPresent ? 'PRESENT' : 'ABSENT', px + pillW / 2, py + 3.9, { align: 'center' });
      }
    },
    didDrawPage: (data) => {
      // Compact running header on pages 2+
      if (data.pageNumber > 1) {
        doc.setFillColor(brandDark[0], brandDark[1], brandDark[2]);
        doc.rect(0, 0, pageWidth, 12, 'F');
        doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
        doc.rect(0, 12, pageWidth, 1, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(255, 255, 255);
        doc.text(`${form.title.slice(0, 56)} — Attendance Sheet`, marginX, 7.8);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(226, 232, 240);
        doc.text(`${settings.departmentName} · ${dateLabel}`, pageWidth - marginX, 7.8, {
          align: 'right',
        });
      }
    },
  });

  // =========================================================================
  // 5. OFFICIAL VERIFICATION & SIGN-OFF BLOCK
  // =========================================================================
  const finalY =
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? cursorY + 30;
  let signY = finalY + 14;
  if (signY + 26 > pageHeight - 18) {
    doc.addPage();
    signY = 28;
  }

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, signY, contentWidth, 24, 2.5, 2.5, 'FD');

  // Left signature line
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  doc.line(marginX + 8, signY + 13.5, marginX + 76, signY + 13.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.adminName || 'Event Coordinator', marginX + 8, signY + 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Prepared & Verified By · ${settings.adminTitle || 'Coordinator'}`,
    marginX + 8,
    signY + 21.8
  );

  // Right signature line
  const rightSigStart = pageWidth - marginX - 76;
  doc.line(rightSigStart, signY + 13.5, pageWidth - marginX - 8, signY + 13.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  doc.text('Head of Department / Event Chair', rightSigStart, signY + 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text('Signature & Official Departmental Stamp', rightSigStart, signY + 21.8);

  // =========================================================================
  // 6. CONSISTENT PAGE FOOTERS ACROSS ALL PAGES
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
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
    doc.setTextColor(100, 116, 139);
    const footerLeftMaxW = Math.max(40, contentWidth - pageLabelW - 8);
    const leftFooter = truncateTextToMaxWidth(
      `${instLabel} · Official Attendance Register`,
      footerLeftMaxW,
      (s) => doc.getTextWidth(s)
    );
    doc.text(leftFooter, marginX, pageHeight - 10);
    doc.setFont('helvetica', 'bold');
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

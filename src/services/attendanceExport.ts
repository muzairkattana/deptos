import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  computeAttendanceStats,
  extractParticipantRegNo,
  getRecordAttendance,
  isLinkedGoogleForm,
  type AttendanceStats,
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
  isPhoneColumnHeader,
  preserveExactPhoneString,
} from '../utils/phoneFormat';
import { isExcludedVerifiedExportColumn } from '../utils/passFooterFormat';

export interface AttendanceExportRow {
  serialNo: number;
  recordId: string;
  participantName: string;
  regNo: string;
  email: string;
  phone: string;
  verificationCode: string;
  attendanceStatus: 'Present' | 'Absent';
  methodLabel: string;
  checkedInAtIso: string;
  checkedInTimeLabel: string;
  recordStatus: string;
  extraFields: Record<string, string>;
}

export interface AttendanceExportModel {
  formTitle: string;
  venue: string;
  category: string;
  isGoogleForm: boolean;
  generatedAtIso: string;
  generatedDateLabel: string;
  generatedTimeLabel: string;
  refNo: string;
  stats: AttendanceStats;
  qrCheckedInCount: number;
  manualCheckedInCount: number;
  extraFieldColumns: Array<{ id: string; label: string }>;
  rows: AttendanceExportRow[];
}

function slugifyFileName(text: string): string {
  return (
    String(text || 'attendance')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 44) || 'attendance'
  );
}

function getDateStamp(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

function formatFullDateTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return '';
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

function darkenRgb([r, g, b]: [number, number, number], factor = 0.72): [number, number, number] {
  return [
    Math.max(0, Math.round(r * factor)),
    Math.max(0, Math.round(g * factor)),
    Math.max(0, Math.round(b * factor)),
  ];
}

function tintRgb([r, g, b]: [number, number, number], mix = 0.9): [number, number, number] {
  return [
    Math.round(r + (255 - r) * mix),
    Math.round(g + (255 - g) * mix),
    Math.round(b + (255 - b) * mix),
  ];
}

async function loadImageAsDataUrl(src?: string): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith('data:image/')) return src;
  if (typeof fetch !== 'function' || typeof FileReader === 'undefined') return null;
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

const STANDARD_FIELD_PATTERN =
  /\b(full\s*name|participant\s*name|student\s*name|name|reg|registration|roll|email|e-mail|mail|phone|whatsapp|mobile|cell|contact)\b/i;

/**
 * Pure, deterministic attendance export model used by both the PDF and Excel generators.
 */
export function buildAttendanceExportModel(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings,
  now: Date = new Date()
): AttendanceExportModel {
  const stats = computeAttendanceStats(records);
  let qrCheckedInCount = 0;
  let manualCheckedInCount = 0;

  const extraFieldColumns = (form.fields || [])
    .filter((f) => !STANDARD_FIELD_PATTERN.test(`${f.id} ${f.label}`))
    .slice(0, 6)
    .map((f) => ({ id: f.id, label: f.label }));

  const rows: AttendanceExportRow[] = records.map((rec, idx) => {
    const att = getRecordAttendance(rec);
    if (att.status === 'Present') {
      if (att.method === 'qr') qrCheckedInCount += 1;
      else manualCheckedInCount += 1;
    }

    const extraFields: Record<string, string> = {};
    for (const col of extraFieldColumns) {
      extraFields[col.id] = (rec.data?.[col.id] ?? '').trim();
    }

    return {
      serialNo: idx + 1,
      recordId: rec.id,
      participantName: extractParticipantName(rec, form),
      regNo: extractParticipantRegNo(rec, form) || '—',
      email: extractRecordEmail(rec) || '—',
      phone: extractRecordPhone(rec, form) || '—',
      verificationCode: getRecordVerificationCode(rec, settings.refPrefix),
      attendanceStatus: att.status,
      methodLabel:
        att.status === 'Present'
          ? att.method === 'qr'
            ? 'QR Scan'
            : 'Manual'
          : '—',
      checkedInAtIso: att.checkedInAt || '',
      checkedInTimeLabel: att.status === 'Present' ? formatShortTime(att.checkedInAt) : '—',
      recordStatus: rec.status,
      extraFields,
    };
  });

  const cleanPrefix = (settings.refPrefix || 'ORG/2026').replace(/\/+$/, '');
  const refNo = `${cleanPrefix}/ATT-${String(100 + ((records.length * 29 + 13) % 899))}`;

  const generatedDateLabel = now.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const generatedTimeLabel = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  return {
    formTitle: form.title,
    venue: form.venue || 'Main Venue',
    category: form.category || 'Event',
    isGoogleForm: isLinkedGoogleForm(form),
    generatedAtIso: now.toISOString(),
    generatedDateLabel,
    generatedTimeLabel,
    refNo,
    stats,
    qrCheckedInCount,
    manualCheckedInCount,
    extraFieldColumns,
    rows,
  };
}

/**
 * Generates a polished, multi-sheet Excel (.xlsx) workbook buffer containing:
 * 1. "Attendance Sheet" (all participants + check-in method/time + extra form columns)
 * 2. "Present Only" (checked-in roster)
 * 3. "Attendance Summary" (KPIs, event metadata, QR vs Manual breakdown)
 */
export function buildAttendanceWorkbookBytes(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings,
  now: Date = new Date()
): { bytes: Uint8Array; fileName: string; model: AttendanceExportModel } {
  const model = buildAttendanceExportModel(form, records, settings, now);
  const wb = XLSX.utils.book_new();

  // Sheet 1: Complete Attendance Sheet (All Participants; excludes internal Verified/Record Status)
  const visibleExtraCols = model.extraFieldColumns.filter(
    (c) => !isExcludedVerifiedExportColumn(c.label)
  );
  const extraHeaders = visibleExtraCols.map((c) => c.label);
  const mainHeaders = [
    'S.No',
    'Participant Name',
    'Registration No',
    'Phone / WhatsApp',
    'Email Address',
    ...extraHeaders,
    'Verification Code',
    'Attendance Status',
    'Check-In Method',
    'Check-In Time',
  ];

  const mainPhoneCols = new Set<number>([3]);
  visibleExtraCols.forEach((c, idx) => {
    if (isPhoneColumnHeader(c.label)) mainPhoneCols.add(5 + idx);
  });

  const mainRows = model.rows.map((r) => [
    r.serialNo,
    r.participantName,
    r.regNo === '—' ? '' : r.regNo,
    r.phone === '—' ? '' : preserveExactPhoneString(r.phone),
    r.email === '—' ? '' : r.email,
    ...visibleExtraCols.map((c) => {
      const val = r.extraFields[c.id] || '';
      return isPhoneColumnHeader(c.label) ? preserveExactPhoneString(val) : val;
    }),
    r.verificationCode,
    r.attendanceStatus,
    r.methodLabel === '—' ? '' : r.methodLabel,
    formatFullDateTime(r.checkedInAtIso),
  ]);

  const allSheet = XLSX.utils.aoa_to_sheet([mainHeaders, ...mainRows]);
  enforceExactStringCellsInWorksheet(allSheet as Record<string, any>, mainPhoneCols);
  allSheet['!cols'] = mainHeaders.map((header, colIdx) => {
    const maxLen = Math.max(
      header.length,
      ...mainRows.map((row) => String(row[colIdx] ?? '').length)
    );
    return { wch: Math.min(Math.max(maxLen + 4, 10), 40) };
  });
  const lastColRef = XLSX.utils.encode_col(mainHeaders.length - 1);
  allSheet['!autofilter'] = {
    ref: `A1:${lastColRef}${Math.max(1, mainRows.length + 1)}`,
  };
  XLSX.utils.book_append_sheet(wb, allSheet, 'Attendance Sheet');

  // Sheet 2: Present Participants Only
  const presentHeaders = [
    'S.No',
    'Participant Name',
    'Registration No',
    'Phone / WhatsApp',
    'Email Address',
    'Check-In Method',
    'Check-In Time',
  ];
  const presentRows = model.rows
    .filter((r) => r.attendanceStatus === 'Present')
    .map((r, idx) => [
      idx + 1,
      r.participantName,
      r.regNo === '—' ? '' : r.regNo,
      r.phone === '—' ? '' : preserveExactPhoneString(r.phone),
      r.email === '—' ? '' : r.email,
      r.methodLabel,
      formatFullDateTime(r.checkedInAtIso),
    ]);
  const presentSheet = XLSX.utils.aoa_to_sheet([presentHeaders, ...presentRows]);
  enforceExactStringCellsInWorksheet(presentSheet as Record<string, any>, new Set([3]));
  presentSheet['!cols'] = [
    { wch: 8 },
    { wch: 28 },
    { wch: 18 },
    { wch: 18 },
    { wch: 30 },
    { wch: 16 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, presentSheet, 'Present Only');

  // Sheet 3: Executive Summary
  const summaryRows = [
    ['OFFICIAL ATTENDANCE REPORT — EXECUTIVE SUMMARY', ''],
    ['Organization / University', settings.universityName],
    ['Department / Unit', settings.departmentName],
    ['Event / Form Title', model.formTitle],
    ['Form Source', model.isGoogleForm ? 'Linked Google Form' : 'Workspace Form'],
    ['Venue', model.venue],
    ['Reference No', model.refNo],
    ['Generated On', `${model.generatedDateLabel} at ${model.generatedTimeLabel}`],
    ['Prepared By', `${settings.adminName} (${settings.adminTitle})`],
    [],
    ['ATTENDANCE METRICS', 'VALUE'],
    ['Total Registered Participants', model.stats.total],
    ['Total Present', model.stats.present],
    ['Total Absent', model.stats.absent],
    ['Attendance Rate', `${model.stats.rate}%`],
    ['Checked In via QR Scan', model.qrCheckedInCount],
    ['Checked In Manually', model.manualCheckedInCount],
  ];
  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  summarySheet['!cols'] = [{ wch: 34 }, { wch: 46 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary & Stats');

  const arrayBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const bytes = new Uint8Array(arrayBuf);
  const fileName = `${slugifyFileName(form.title)}_attendance_${getDateStamp(now)}.xlsx`;

  return { bytes, fileName, model };
}

export async function downloadAttendanceExcelSheet(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<string> {
  const { bytes, fileName } = buildAttendanceWorkbookBytes(form, records, settings);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  await saveOrShareBlob(blob, fileName, `${form.title} — Attendance Excel Sheet`);
  return fileName;
}

/**
 * Generates an executive, publication-grade Landscape A4 Attendance Sheet PDF
 * featuring a deep branded hero letterhead, 4 KPI stat cards with an inline vector
 * progress gauge, color-coded Present/Absent status badges, clean contact details,
 * check-in method/time, repeating headers, page numbers, and an official sign-off block.
 */
export async function buildAttendancePdfDocument(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings,
  now: Date = new Date()
): Promise<{ doc: jsPDF; fileName: string; model: AttendanceExportModel }> {
  const model = buildAttendanceExportModel(form, records, settings, now);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 210mm
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 269mm

  const brandRgb = hexToRgb(settings.accentColor || '#1B3B8C');
  const brandDarkRgb = darkenRgb(brandRgb, 0.72);
  const brandSoftRgb = tintRgb(brandRgb, 0.92);
  const emeraldRgb: [number, number, number] = [5, 150, 105];
  const emeraldBgRgb: [number, number, number] = [220, 252, 231];
  const emeraldTextRgb: [number, number, number] = [22, 101, 52];
  const roseBgRgb: [number, number, number] = [254, 242, 242];
  const roseTextRgb: [number, number, number] = [185, 28, 28];
  const amberRgb: [number, number, number] = [217, 119, 6];

  // =========================================================================
  // 1. HERO BRANDED LETTERHEAD BANNER (Top 36mm)
  // =========================================================================
  doc.setFillColor(brandDarkRgb[0], brandDarkRgb[1], brandDarkRgb[2]);
  doc.rect(0, 0, pageWidth, 34, 'F');

  // Subtle decorative brand accent strip along the right corner & bottom edge
  doc.setFillColor(brandRgb[0], brandRgb[1], brandRgb[2]);
  doc.rect(pageWidth - 96, 0, 96, 34, 'F');
  doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
  doc.rect(0, 34, pageWidth, 1.6, 'F');

  // Official Logo in crisp white badge frame (if configured)
  const logoSrc = settings.universityLogoDataUrl || settings.logoDataUrl;
  const logoData = await loadImageAsDataUrl(logoSrc);
  let textStartX = marginX;
  if (logoData) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(marginX, 6.5, 21, 21, 3.5, 3.5, 'F');
      const fmt = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(logoData, fmt, marginX + 1.8, 8.3, 17.4, 17.4);
      textStartX = marginX + 26;
    } catch {
      textStartX = marginX;
    }
  }

  // Eyebrow badge text
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(186, 230, 253);
  doc.text('OFFICIAL ATTENDANCE REGISTER', textStartX, 11.2);

  // University / Organization Name
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text((settings.universityName || 'University Operations Portal').slice(0, 56), textStartX, 18.2);

  // Department Name + Tagline
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(226, 232, 240);
  const deptSub = [settings.departmentName, settings.tagline].filter(Boolean).join('  ·  ');
  doc.text(deptSub.slice(0, 74), textStartX, 24.4);

  // Event Title pill-line inside banner footer
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(255, 255, 255);
  doc.text(`Event: ${model.formTitle.slice(0, 68)}`, textStartX, 30.2);

  // Right-side Metadata Block inside Banner
  const rightMetaX = pageWidth - marginX;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(255, 255, 255);
  doc.text(`Ref: ${model.refNo}`, rightMetaX, 11.5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(226, 232, 240);
  doc.text(`Date: ${model.generatedDateLabel} · ${model.generatedTimeLabel}`, rightMetaX, 17.4, {
    align: 'right',
  });
  doc.text(`Venue: ${model.venue.slice(0, 36)}`, rightMetaX, 23.0, { align: 'right' });
  doc.text(
    model.isGoogleForm ? 'Source: Linked Google Form' : `Category: ${model.category}`,
    rightMetaX,
    28.6,
    { align: 'right' }
  );

  // =========================================================================
  // 2. EXECUTIVE 4-CARD KPI SUMMARY STRIP (y = 41mm..62mm)
  // =========================================================================
  const cardY = 40.5;
  const cardH = 20.5;
  const cardGap = 4.5;
  const cardW = (contentWidth - cardGap * 3) / 4;

  const drawKpiCard = (
    index: number,
    label: string,
    value: string,
    sub: string,
    accent: [number, number, number],
    bgTint: [number, number, number] = [255, 255, 255]
  ) => {
    const x = marginX + index * (cardW + cardGap);
    doc.setFillColor(bgTint[0], bgTint[1], bgTint[2]);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cardY, cardW, cardH, 2.5, 2.5, 'FD');

    // Left vertical color bar
    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.roundedRect(x, cardY, 2.2, cardH, 1.2, 1.2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(label.toUpperCase(), x + 6, cardY + 6.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(15, 23, 42);
    doc.text(value, x + 6, cardY + 13.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(sub, x + 6, cardY + 18.2);
  };

  drawKpiCard(
    0,
    'Total Registered',
    String(model.stats.total),
    `${model.isGoogleForm ? 'Google Form' : 'Form'} Roster`,
    brandRgb,
    brandSoftRgb
  );
  drawKpiCard(
    1,
    'Present',
    String(model.stats.present),
    `QR: ${model.qrCheckedInCount}  ·  Manual: ${model.manualCheckedInCount}`,
    emeraldRgb,
    [240, 253, 244]
  );
  drawKpiCard(
    2,
    'Absent',
    String(model.stats.absent),
    model.stats.absent === 0 ? 'Full attendance achieved' : 'Not checked in',
    amberRgb,
    [255, 251, 235]
  );

  // Card 4: Attendance Rate with inline vector progress bar
  {
    const x = marginX + 3 * (cardW + cardGap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cardY, cardW, cardH, 2.5, 2.5, 'FD');
    doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
    doc.roundedRect(x, cardY, 2.2, cardH, 1.2, 1.2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text('ATTENDANCE RATE', x + 6, cardY + 6.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15.5);
    doc.setTextColor(emeraldTextRgb[0], emeraldTextRgb[1], emeraldTextRgb[2]);
    doc.text(`${model.stats.rate}%`, x + 6, cardY + 13.4);

    // Inline progress bar track + emerald fill
    const barX = x + 6;
    const barY = cardY + 15.6;
    const barW = cardW - 11;
    doc.setFillColor(226, 232, 240);
    doc.roundedRect(barX, barY, barW, 2.4, 1.2, 1.2, 'F');
    if (model.stats.rate > 0) {
      const fillW = Math.max(2.6, (barW * model.stats.rate) / 100);
      doc.setFillColor(emeraldRgb[0], emeraldRgb[1], emeraldRgb[2]);
      doc.roundedRect(barX, barY, fillW, 2.4, 1.2, 1.2, 'F');
    }
  }

  // =========================================================================
  // 3. STYLED PARTICIPANT ATTENDANCE TABLE
  // =========================================================================
  const head = [
    [
      '#',
      'Participant Name',
      'Reg / ID No',
      'Phone / WhatsApp',
      'Email Address',
      'Verification Code',
      'Attendance',
      'Method',
      'Check-In Time',
    ],
  ];

  const body =
    model.rows.length > 0
      ? model.rows.map((r) => [
          String(r.serialNo),
          r.participantName,
          r.regNo,
          r.phone,
          r.email,
          r.verificationCode,
          r.attendanceStatus.toUpperCase(),
          r.methodLabel,
          r.checkedInTimeLabel,
        ])
      : [['—', 'No registered participants in this form', '—', '—', '—', '—', '—', '—', '—']];

  autoTable(doc, {
    startY: cardY + cardH + 5.5,
    head,
    body,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8.1,
      cellPadding: { top: 2.8, right: 2.6, bottom: 2.8, left: 2.6 },
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: brandDarkRgb,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.7,
      cellPadding: { top: 3.3, right: 2.6, bottom: 3.3, left: 2.6 },
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold', textColor: [71, 85, 105] },
      1: { cellWidth: 44, fontStyle: 'bold' },
      2: { cellWidth: 27, font: 'courier', fontSize: 7.8 },
      3: { cellWidth: 30, font: 'courier', fontSize: 7.6 },
      4: { cellWidth: 49, fontSize: 7.6, textColor: [51, 65, 85] },
      5: { cellWidth: 37, font: 'courier', fontSize: 7.2, textColor: [71, 85, 105] },
      6: { cellWidth: 24, halign: 'center', fontStyle: 'bold' },
      7: { cellWidth: 22, halign: 'center', fontSize: 7.8 },
      8: { cellWidth: 26, halign: 'center', font: 'courier', fontSize: 7.6 },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.column.index === 6) {
        const val = String(hookData.cell.raw || '').toUpperCase();
        if (val === 'PRESENT') {
          hookData.cell.styles.fillColor = emeraldBgRgb;
          hookData.cell.styles.textColor = emeraldTextRgb;
        } else if (val === 'ABSENT') {
          hookData.cell.styles.fillColor = roseBgRgb;
          hookData.cell.styles.textColor = roseTextRgb;
        }
      }
      if (hookData.section === 'body' && hookData.column.index === 7) {
        const val = String(hookData.cell.raw || '');
        if (val === 'QR Scan') {
          hookData.cell.styles.textColor = brandRgb;
          hookData.cell.styles.fontStyle = 'bold';
        }
      }
    },
    margin: { left: marginX, right: marginX, top: 18, bottom: 26 },
  });

  // =========================================================================
  // 4. OFFICIAL SIGN-OFF & VERIFICATION FOOTER BLOCK (Final Page)
  // =========================================================================
  const finalY =
    ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 120) + 11;
  let sigY = finalY;
  if (sigY > pageHeight - 34) {
    doc.addPage();
    sigY = 26;
  }

  // Optional Official Stamp & Authorized Signature images
  if (settings.officialStampDataUrl) {
    const stampData = await loadImageAsDataUrl(settings.officialStampDataUrl);
    if (stampData) {
      try {
        const stampFmt = stampData.includes('image/png') ? 'PNG' : 'JPEG';
        doc.addImage(stampData, stampFmt, pageWidth / 2 - 11, sigY - 4, 22, 22);
      } catch {
        // Ignore invalid stamp
      }
    }
  }
  if (settings.authorizedSignatureDataUrl) {
    const sigData = await loadImageAsDataUrl(settings.authorizedSignatureDataUrl);
    if (sigData) {
      try {
        const sigFmt = sigData.includes('image/png') ? 'PNG' : 'JPEG';
        doc.addImage(sigData, sigFmt, pageWidth - 78, sigY - 6, 42, 13);
      } catch {
        // Ignore invalid signature
      }
    }
  }

  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);

  // Left signature line: Event Coordinator / Admin
  doc.line(marginX + 4, sigY + 10, marginX + 68, sigY + 10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.adminName || 'Department Coordinator', marginX + 4, sigY + 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.adminTitle || 'Event Administrator', marginX + 4, sigY + 19.2);

  // Center verification summary stamp line
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(brandRgb[0], brandRgb[1], brandRgb[2]);
  doc.text(
    `Verified Attendance Summary: ${model.stats.present} Present / ${model.stats.absent} Absent (${model.stats.rate}%)`,
    pageWidth / 2,
    sigY + 14.5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Generated ${model.generatedDateLabel} at ${model.generatedTimeLabel}`,
    pageWidth / 2,
    sigY + 18.8,
    { align: 'center' }
  );

  // Right signature line: Head of Department
  const rightSigX = pageWidth - marginX - 68;
  doc.line(rightSigX, sigY + 10, pageWidth - marginX - 4, sigY + 10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(15, 23, 42);
  doc.text(settings.hodName || 'Head of Department', rightSigX, sigY + 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(71, 85, 105);
  doc.text(settings.hodTitle || 'Approving Authority', rightSigX, sigY + 19.2);

  // =========================================================================
  // 5. CONSISTENT FOOTER BAR ON EVERY PAGE
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    // Subtle mini-header accent line on continuation pages (page 2+)
    if (p > 1) {
      doc.setFillColor(brandDarkRgb[0], brandDarkRgb[1], brandDarkRgb[2]);
      doc.rect(0, 0, pageWidth, 3.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(`${model.formTitle} — Attendance Register`, marginX, 11.5);
      doc.text(`Ref: ${model.refNo}`, pageWidth - marginX, 11.5, { align: 'right' });
      doc.setDrawColor(226, 232, 240);
      doc.line(marginX, 13.5, pageWidth - marginX, 13.5);
    }

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 14.5, pageWidth - marginX, pageHeight - 14.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${settings.universityName} · ${settings.departmentName}`,
      marginX,
      pageHeight - 10
    );
    doc.text(
      `Official Attendance Sheet · Ref ${model.refNo} · Page ${p} of ${totalPages}`,
      pageWidth - marginX,
      pageHeight - 10,
      { align: 'right' }
    );
    drawPdfStudioFooter(doc, pageWidth, pageHeight - 5, { fontSize: 6.5 });
  }

  const fileName = `${slugifyFileName(form.title)}_attendance_${getDateStamp(now)}.pdf`;
  return { doc, fileName, model };
}

export async function downloadAttendancePdfSheet(
  form: DeptForm,
  records: FormRecord[],
  settings: DeptSettings
): Promise<string> {
  const { doc, fileName } = await buildAttendancePdfDocument(form, records, settings);
  const blob = doc.output('blob');
  await saveOrShareBlob(blob, fileName, `${form.title} — Official Attendance PDF`);
  return fileName;
}

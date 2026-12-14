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
 * styled in Deep Heritage Forest Emerald, Burnished Antique Gold, and Warm Archival Ivory.
 * Features a bespoke institutional letterhead, dedicated event context ribbon, 4 crisp KPI
 * summary cards with vector progress gauge, precision-aligned table with drawn Present/Absent
 * status pills, repeating continuation headers, and a formal verification sign-off block.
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
  const P = ATTENDANCE_PDF_PALETTE;

  const fitText = (text: string, maxWidth: number): string =>
    truncateTextToMaxWidth(text, maxWidth, (candidate) => doc.getTextWidth(candidate));

  // =========================================================================
  // 1. PRESTIGE INSTITUTIONAL LETTERHEAD BAND (Deep Heritage Forest + Gold)
  // =========================================================================
  const heroHeight = 31;
  const rightPanelW = 92;
  const rightPanelX = pageWidth - rightPanelW;

  // Deep Heritage Forest base band
  doc.setFillColor(...P.forestDeep);
  doc.rect(0, 0, pageWidth, heroHeight, 'F');

  // Subtle architectural tone panel on the right for metadata
  doc.setFillColor(...P.forestMid);
  doc.rect(rightPanelX, 0, rightPanelW, heroHeight, 'F');

  // Precision Burnished Gold vertical divider between identity and metadata
  doc.setDrawColor(...P.goldAccent);
  doc.setLineWidth(0.45);
  doc.line(rightPanelX, 5.2, rightPanelX, heroHeight - 5.2);

  // Signature Burnished Antique Gold accent rule along bottom edge of header
  doc.setFillColor(...P.goldAccent);
  doc.rect(0, heroHeight, pageWidth, 1.3, 'F');

  // Institution Crest / Logo rendered transparently without a white square box
  const logoSrc =
    settings.universityLogoDataUrl ||
    settings.logoDataUrl ||
    '/assets/aistudio/small_logo_3a03b7a5.png';
  const logoData = await loadImageAsDataUrl(logoSrc);
  let textStartX = marginX;
  if (logoData) {
    try {
      const fmt = logoData.includes('image/png') ? 'PNG' : 'JPEG';
      const logoSize = 21.5;
      const logoY = (heroHeight - logoSize) / 2;
      doc.addImage(logoData, fmt, marginX, logoY, logoSize, logoSize);
      // Whisper-thin circular Champagne Gold rim around the circular crest (no fill)
      doc.setDrawColor(...P.goldChampagne);
      doc.setLineWidth(0.32);
      doc.circle(marginX + logoSize / 2, logoY + logoSize / 2, logoSize / 2 + 0.35, 'S');
      textStartX = marginX + logoSize + 4.5;
    } catch {
      textStartX = marginX;
    }
  }

  const maxLeftTextW = Math.max(80, rightPanelX - textStartX - 6);

  // Eyebrow kicker in Champagne Gold
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(...P.goldChampagne);
  doc.text('OFFICIAL ATTENDANCE REGISTER', textStartX, 10.6);

  // University / Organization Name
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.2);
  doc.setTextColor(...P.paperWhite);
  doc.text(
    fitText(settings.universityName || 'University Operations Portal', maxLeftTextW),
    textStartX,
    17.6
  );

  // Deduplicated Department / Portal Subtitle
  const deptSubtitle = formatAttendanceDepartmentSubtitle(
    settings.universityName,
    settings.departmentName,
    settings.tagline
  );
  if (deptSubtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(...P.headerSubtleText);
    doc.text(fitText(deptSubtitle, maxLeftTextW), textStartX, 23.6);
  }

  // Optional Campus Address Line
  if (settings.address) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...P.headerAddressText);
    doc.text(fitText(settings.address, maxLeftTextW), textStartX, 28.2);
  }

  // Right-side Metadata Block inside architectural emerald panel
  const rightMetaX = pageWidth - marginX;
  const maxRightMetaW = rightPanelW - marginX - 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...P.goldChampagne);
  doc.text(fitText(`REF  ·  ${model.refNo}`, maxRightMetaW), rightMetaX, 10.4, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(...P.paperWhite);
  doc.text(
    fitText(`Issued: ${model.generatedDateLabel}  ·  ${model.generatedTimeLabel}`, maxRightMetaW),
    rightMetaX,
    16.2,
    { align: 'right' }
  );

  doc.setFontSize(7.5);
  doc.setTextColor(...P.headerSubtleText);
  doc.text(fitText(`Venue: ${model.venue}`, maxRightMetaW), rightMetaX, 21.6, { align: 'right' });
  doc.text(
    fitText(
      model.isGoogleForm ? 'Source: Linked Google Form' : `Category: ${model.category}`,
      maxRightMetaW
    ),
    rightMetaX,
    26.8,
    { align: 'right' }
  );

  // =========================================================================
  // 2. DEDICATED EVENT & PROGRAM CONTEXT RIBBON (y = 35.8..48.2mm)
  // =========================================================================
  const ribbonY = heroHeight + 4.8;
  const ribbonH = 12.6;
  doc.setFillColor(...P.ivorySurface);
  doc.setDrawColor(...P.stoneBorder);
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, ribbonY, contentWidth, ribbonH, 2.2, 2.2, 'FD');

  // Left: Event / Program Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(...P.forestAccent);
  doc.text('EVENT / SESSION TITLE', marginX + 4.5, ribbonY + 4.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.8);
  doc.setTextColor(...P.inkPrimary);
  doc.text(fitText(model.formTitle, 174), marginX + 4.5, ribbonY + 9.9);

  // Subtle vertical separator inside ribbon
  const ribbonSepX = marginX + 184;
  doc.setDrawColor(...P.stoneBorder);
  doc.setLineWidth(0.25);
  doc.line(ribbonSepX, ribbonY + 2.6, ribbonSepX, ribbonY + ribbonH - 2.6);

  // Right: Coordinator / Prepared By
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.4);
  doc.setTextColor(...P.inkMuted);
  doc.text('COORDINATOR / PREPARED BY', ribbonSepX + 4.5, ribbonY + 4.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...P.inkSecondary);
  const coordinatorLine = [settings.adminName || 'Department Coordinator', settings.adminTitle]
    .filter(Boolean)
    .join(' · ');
  doc.text(
    fitText(coordinatorLine, contentWidth - (ribbonSepX - marginX) - 9),
    ribbonSepX + 4.5,
    ribbonY + 9.6
  );

  // =========================================================================
  // 3. EXECUTIVE 4-CARD KPI SUMMARY STRIP (y = 51.8..71.8mm)
  // =========================================================================
  const cardY = ribbonY + ribbonH + 3.6;
  const cardH = 19.6;
  const cardGap = 4.5;
  const cardW = (contentWidth - cardGap * 3) / 4;

  const drawKpiCard = (
    index: number,
    label: string,
    value: string,
    sub: string,
    topRuleColor: [number, number, number],
    bgColor: [number, number, number],
    borderColor: [number, number, number],
    valueColor: [number, number, number]
  ) => {
    const x = marginX + index * (cardW + cardGap);
    doc.setFillColor(...bgColor);
    doc.setDrawColor(...borderColor);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cardY, cardW, cardH, 2.2, 2.2, 'FD');

    // Precision inset top accent rule (clean institutional bar, zero clunky left stripe)
    doc.setFillColor(...topRuleColor);
    doc.roundedRect(x + 2.5, cardY + 0.35, cardW - 5, 1.0, 0.5, 0.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...P.inkMuted);
    doc.text(label.toUpperCase(), x + 4.5, cardY + 5.9);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15.5);
    doc.setTextColor(...valueColor);
    doc.text(value, x + 4.5, cardY + 13.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.1);
    doc.setTextColor(...P.inkSecondary);
    doc.text(fitText(sub, cardW - 9), x + 4.5, cardY + 17.6);
  };

  drawKpiCard(
    0,
    'Total Registered',
    String(model.stats.total),
    `${model.isGoogleForm ? 'Linked Google Form' : 'Official Event'} Roster`,
    P.forestDeep,
    P.paperWhite,
    P.stoneBorder,
    P.inkPrimary
  );
  drawKpiCard(
    1,
    'Present',
    String(model.stats.present),
    `QR Scan: ${model.qrCheckedInCount}  ·  Manual: ${model.manualCheckedInCount}`,
    P.presentDot,
    P.presentBg,
    P.presentBorder,
    P.presentText
  );
  drawKpiCard(
    2,
    'Absent',
    String(model.stats.absent),
    model.stats.absent === 0 ? 'Full attendance achieved' : 'Not yet checked in',
    P.absentCardAccent,
    P.absentCardBg,
    P.absentCardBorder,
    P.absentCardValue
  );

  // Card 4: Attendance Rate with crisp vector progress bar & fraction
  {
    const x = marginX + 3 * (cardW + cardGap);
    doc.setFillColor(...P.ivorySurface);
    doc.setDrawColor(...P.stoneBorder);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cardY, cardW, cardH, 2.2, 2.2, 'FD');

    doc.setFillColor(...P.goldAccent);
    doc.roundedRect(x + 2.5, cardY + 0.35, cardW - 5, 1.0, 0.5, 0.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...P.inkMuted);
    doc.text('ATTENDANCE RATE', x + 4.5, cardY + 5.9);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(...P.forestDeep);
    doc.text(`${model.stats.rate}%`, x + 4.5, cardY + 12.9);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(...P.inkSecondary);
    doc.text(
      `${model.stats.present} / ${model.stats.total}`,
      x + cardW - 4.5,
      cardY + 12.6,
      { align: 'right' }
    );

    // Inline vector progress gauge
    const barX = x + 4.5;
    const barY = cardY + 15.1;
    const barW = cardW - 9;
    doc.setFillColor(...P.stoneBorder);
    doc.roundedRect(barX, barY, barW, 2.3, 1.15, 1.15, 'F');
    if (model.stats.rate > 0) {
      const fillW = Math.max(2.6, (barW * model.stats.rate) / 100);
      doc.setFillColor(...P.forestAccent);
      doc.roundedRect(barX, barY, fillW, 2.3, 1.15, 1.15, 'F');
    }
  }

  // =========================================================================
  // 4. PUBLICATION-GRADE PARTICIPANT ATTENDANCE TABLE
  // =========================================================================
  const head = [
    [
      '#',
      'PARTICIPANT NAME',
      'REG / ID NO.',
      'CONTACT NO.',
      'EMAIL ADDRESS',
      'VERIFICATION CODE',
      'ATTENDANCE',
      'METHOD',
      'CHECK-IN TIME',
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
    startY: cardY + cardH + 4.4,
    head,
    body,
    theme: 'grid',
    rowPageBreak: 'avoid',
    styles: {
      font: 'helvetica',
      fontSize: 8.0,
      cellPadding: { top: 2.3, right: 2.5, bottom: 2.3, left: 2.5 },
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
      fontSize: 7.2,
      cellPadding: { top: 3.1, right: 2.5, bottom: 3.3, left: 2.5 },
      lineColor: P.forestDeep,
    },
    alternateRowStyles: {
      fillColor: P.ivorySurface,
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold', textColor: P.inkMuted },
      1: { cellWidth: 43, fontStyle: 'bold', textColor: P.inkPrimary },
      2: { cellWidth: 27, font: 'courier', fontSize: 7.7, textColor: P.inkPrimary },
      3: { cellWidth: 29, font: 'courier', fontSize: 7.5, textColor: P.inkSecondary },
      4: { cellWidth: 47, fontSize: 7.5, textColor: P.inkSecondary },
      5: { cellWidth: 36, font: 'courier', fontSize: 7.1, textColor: P.inkMuted },
      6: { cellWidth: 26, halign: 'center', fontStyle: 'bold' },
      7: { cellWidth: 23, halign: 'center', fontSize: 7.7, textColor: P.inkSecondary },
      8: { cellWidth: 28, halign: 'center', font: 'courier', fontSize: 7.5, textColor: P.inkSecondary },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'head' && [0, 6, 7, 8].includes(hookData.column.index)) {
        hookData.cell.styles.halign = 'center';
      }
      if (hookData.section === 'body' && hookData.column.index === 6 && model.rows.length > 0) {
        // Suppress default text so didDrawCell draws a crisp centered vector status pill
        hookData.cell.text = [''];
      }
      if (hookData.section === 'body' && hookData.column.index === 7) {
        const val = String(hookData.cell.raw || '');
        if (val === 'QR Scan') {
          hookData.cell.styles.textColor = P.forestAccent;
          hookData.cell.styles.fontStyle = 'bold';
        } else if (val === 'Manual') {
          hookData.cell.styles.textColor = P.inkPrimary;
          hookData.cell.styles.fontStyle = 'bold';
        } else {
          hookData.cell.styles.textColor = P.inkMuted;
        }
      }
    },
    didDrawCell: (hookData) => {
      // Crisp Burnished Gold hairline along the bottom edge of the table header row
      if (hookData.section === 'head') {
        doc.setDrawColor(...P.goldAccent);
        doc.setLineWidth(0.55);
        doc.line(
          hookData.cell.x,
          hookData.cell.y + hookData.cell.height,
          hookData.cell.x + hookData.cell.width,
          hookData.cell.y + hookData.cell.height
        );
      }

      // Draw refined Present / Absent rounded status pill with indicator dot
      if (hookData.section === 'body' && hookData.column.index === 6 && model.rows.length > 0) {
        const rawStatus = String(hookData.cell.raw || '').toUpperCase();
        const isPresent = rawStatus === 'PRESENT';
        const pillW = 21.4;
        const pillH = 5.2;
        const px = hookData.cell.x + (hookData.cell.width - pillW) / 2;
        const py = hookData.cell.y + (hookData.cell.height - pillH) / 2;
        const centerY = py + pillH / 2;

        doc.setFillColor(...(isPresent ? P.presentBg : P.absentBg));
        doc.setDrawColor(...(isPresent ? P.presentBorder : P.absentBorder));
        doc.setLineWidth(0.25);
        doc.roundedRect(px, py, pillW, pillH, 2.6, 2.6, 'FD');

        // Crisp status dot geometrically aligned on pill centerline
        doc.setFillColor(...(isPresent ? P.presentDot : P.absentDot));
        doc.circle(px + 3.1, centerY, 0.78, 'F');

        // Status label vertically centered on the exact same centerline
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(...(isPresent ? P.presentText : P.absentText));
        doc.text(isPresent ? 'PRESENT' : 'ABSENT', px + pillW / 2 + 1.15, centerY + 0.12, {
          align: 'center',
          baseline: 'middle',
        });
      }
    },
    margin: { left: marginX, right: marginX, top: 18, bottom: 20.5 },
  });

  // =========================================================================
  // 5. RUNNING CONTINUATION HEADERS & CONSISTENT PAGE FOOTERS
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  const instFooterLabel = formatPassInstitutionLabel(
    settings.departmentName,
    settings.universityName
  );

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);

    // Refined continuation header band on page 2+
    if (p > 1) {
      doc.setFillColor(...P.forestDeep);
      doc.rect(0, 0, pageWidth, 2.8, 'F');
      doc.setFillColor(...P.goldAccent);
      doc.rect(0, 2.8, pageWidth, 0.65, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...P.forestDeep);
      doc.text(fitText(`${model.formTitle} — Official Attendance Register`, 190), marginX, 11.4);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(...P.inkMuted);
      doc.text(`Ref: ${model.refNo}  ·  ${model.generatedDateLabel}`, pageWidth - marginX, 11.4, {
        align: 'right',
      });

      doc.setDrawColor(...P.stoneBorder);
      doc.setLineWidth(0.25);
      doc.line(marginX, 13.8, pageWidth - marginX, 13.8);
    }

    // Bottom footer separator rule
    doc.setDrawColor(...P.stoneBorder);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 14.5, pageWidth - marginX, pageHeight - 14.5);

    const rightFooterText = `Official Attendance Sheet  ·  Ref ${model.refNo}  ·  Page ${p} of ${totalPages}`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    const rightFooterW = doc.getTextWidth(rightFooterText);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...P.inkMuted);
    doc.text(
      fitText(instFooterLabel || settings.universityName || 'Official Attendance Register', contentWidth - rightFooterW - 10),
      marginX,
      pageHeight - 10
    );

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...P.inkSecondary);
    doc.text(rightFooterText, pageWidth - marginX, pageHeight - 10, { align: 'right' });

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

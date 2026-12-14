import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildAttendanceExportModel,
  buildAttendancePdfDocument,
  buildAttendanceWorkbookBytes,
} from './attendanceExport';
import { buildAttendanceSheetPdf } from './attendanceExports';
import { buildOfficialDepartmentPdf } from './exports';
import { applyRecordAttendance } from '../utils/attendanceEngine';
import { createDemoWorkspaceData } from '../data/seedData';
import {
  ATTENDANCE_PDF_PALETTE,
  formatAttendanceDepartmentSubtitle,
} from '../utils/attendancePdfTheme';

const demo = createDemoWorkspaceData();
const form = {
  ...demo.forms[0],
  googleFormUrl: 'https://docs.google.com/forms/d/test-summit/viewform',
};
const rawRecords = demo.records.filter((r) => r.formId === form.id);
const records = rawRecords.map((rec, idx) => {
  if (idx === 0) return applyRecordAttendance(rec, 'Present', 'qr', '2026-11-29T09:15:00.000Z');
  if (idx === 1) return applyRecordAttendance(rec, 'Present', 'manual', '2026-11-29T09:20:00.000Z');
  return rec;
});

test('ATTENDANCE_PDF_PALETTE matches exact UET Mardan Crest Dark Navy Blue (#0C2975) & Burnished Gold', () => {
  const { forestDeep, forestMid, forestAccent, goldAccent, goldChampagne } = ATTENDANCE_PDF_PALETTE;

  // Exact pixel-matched UET Mardan university logo dark navy (#0C2975 = [12, 41, 117])
  assert.deepEqual(forestDeep, [12, 41, 117]);
  assert.ok(forestMid[2] > forestMid[1] && forestMid[1] > forestMid[0]);
  assert.ok(forestAccent[2] > forestAccent[1] && forestAccent[1] > forestAccent[0]);

  // Burnished gold family: warm amber-gold (red > green > blue)
  assert.ok(goldAccent[0] > goldAccent[1] && goldAccent[1] > goldAccent[2]);
  assert.ok(goldChampagne[0] > goldChampagne[1] && goldChampagne[1] > goldChampagne[2]);
});

test('formatAttendanceDepartmentSubtitle deduplicates repeated university names cleanly', () => {
  assert.equal(
    formatAttendanceDepartmentSubtitle(
      'University of Engineering and Technology Mardan',
      'University of Engineering and Technology Mardan — University Portal',
      'Academic Excellence'
    ),
    'University Portal  ·  Academic Excellence'
  );
  assert.equal(
    formatAttendanceDepartmentSubtitle(
      'University of Engineering and Technology Mardan',
      'University of Engineering and Technology Mardan',
      'Official Portal'
    ),
    'Official Portal'
  );
  assert.equal(
    formatAttendanceDepartmentSubtitle(
      'University of Engineering and Technology Mardan',
      'Department of Computer Science',
      ''
    ),
    'Department of Computer Science'
  );
});

test('buildAttendanceExportModel computes accurate totals, QR/Manual split, and participant rows', () => {
  const model = buildAttendanceExportModel(form, records, demo.settings, new Date('2026-11-29T10:00:00Z'));

  assert.equal(model.formTitle, form.title);
  assert.equal(model.isGoogleForm, true);
  assert.equal(model.stats.total, records.length);
  assert.equal(model.stats.present, 2);
  assert.equal(model.stats.absent, records.length - 2);
  assert.equal(model.qrCheckedInCount, 1);
  assert.equal(model.manualCheckedInCount, 1);
  assert.equal(model.rows.length, records.length);
  assert.equal(model.rows[0].attendanceStatus, 'Present');
  assert.equal(model.rows[0].methodLabel, 'QR Scan');
  assert.equal(model.rows[1].attendanceStatus, 'Present');
  assert.equal(model.rows[1].methodLabel, 'Manual');
  assert.equal(model.rows[2].attendanceStatus, 'Absent');
});

test('buildAttendanceWorkbookBytes produces a valid 3-sheet .xlsx workbook containing all participants', () => {
  const { bytes, fileName } = buildAttendanceWorkbookBytes(
    form,
    records,
    demo.settings,
    new Date('2026-11-29T10:00:00Z')
  );

  assert.ok(fileName.endsWith('.xlsx'));
  // XLSX files are ZIP containers starting with PK (0x50, 0x4B)
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);

  const parsedWb = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(parsedWb.SheetNames, ['Attendance Sheet', 'Present Only', 'Summary & Stats']);

  const allSheetRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
    parsedWb.Sheets['Attendance Sheet']
  );
  assert.equal(allSheetRows.length, records.length);
  assert.equal(allSheetRows[0]['Attendance Status'], 'Present');
  assert.equal(allSheetRows[0]['Check-In Method'], 'QR Scan');

  const presentRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
    parsedWb.Sheets['Present Only']
  );
  assert.equal(presentRows.length, 2);
});

test('buildAttendancePdfDocument produces a valid multi-element Landscape A4 PDF with Forest Emerald & Gold palette', async () => {
  const { doc, fileName, model } = await buildAttendancePdfDocument(
    form,
    records,
    { ...demo.settings, accentColor: '#1B3B8C', logoDataUrl: '', universityLogoDataUrl: '' },
    new Date('2026-11-29T10:00:00Z')
  );

  assert.ok(fileName.endsWith('.pdf'));
  assert.equal(model.rows.length, records.length);
  assert.ok(doc.getNumberOfPages() >= 1);

  const pdfText = doc.output('datauristring');
  assert.ok(pdfText.startsWith('data:application/pdf'));
  const rawBuffer = new Uint8Array(doc.output('arraybuffer'));
  const header = String.fromCharCode(rawBuffer[0], rawBuffer[1], rawBuffer[2], rawBuffer[3], rawBuffer[4]);
  assert.equal(header, '%PDF-');

  const rawPdfLatin1 = Buffer.from(rawBuffer).toString('latin1');
  assert.ok(rawPdfLatin1.includes('Powered by UZAIR AI STUDIO'));
  assert.ok(rawPdfLatin1.includes('+92 343 3885835'));
  assert.ok(rawPdfLatin1.includes('https://share.google/LPHpCAd8RWXVvhFr9'));
  assert.ok(rawPdfLatin1.includes('https://wa.me/923433885835'));
  // Confirm exact UET Mardan Logo Dark Navy Blue (#0C2975 -> 12/255 ≈ 0.047, 41/255 ≈ 0.161, 117/255 ≈ 0.459) is present
  assert.ok(rawPdfLatin1.includes('0.047 0.161 0.459 rg'));
  // Confirm dark forest green (#0F3D2E -> 0.059 0.239 0.180) is replaced
  assert.equal(rawPdfLatin1.includes('0.059 0.239 0.180'), false);
  // Confirm the removed bottom sign-off & verification summary block is no longer rendered
  assert.equal(rawPdfLatin1.includes('VERIFIED ATTENDANCE SUMMARY'), false);
  assert.equal(rawPdfLatin1.includes('Prepared & Verified'), false);
});

test('buildAttendancePdfDocument paginates cleanly across multiple pages with 24+ participants', async () => {
  const manyRecords = Array.from({ length: 24 }, (_, idx) => {
    const base = records[idx % records.length];
    const cloned = {
      ...base,
      id: `rec-bulk-${idx + 1}`,
      verificationCode: `DEPTOS-2026-BULK-${String(idx + 1).padStart(3, '0')}`,
      data: {
        ...base.data,
        fullName: `Participant ${idx + 1} Ahmad Khan`,
        regNo: `25MDCS${String(idx + 101)}`,
      },
    };
    if (idx % 3 === 0) return applyRecordAttendance(cloned, 'Present', 'qr', '2026-11-29T09:15:00.000Z');
    if (idx % 3 === 1) return applyRecordAttendance(cloned, 'Present', 'manual', '2026-11-29T09:20:00.000Z');
    return applyRecordAttendance(cloned, 'Absent', 'manual');
  });

  const { doc } = await buildAttendancePdfDocument(
    form,
    manyRecords,
    { ...demo.settings, accentColor: '#2563EB', logoDataUrl: '', universityLogoDataUrl: '' },
    new Date('2026-11-29T10:00:00Z')
  );

  assert.ok(doc.getNumberOfPages() >= 2, `Expected >= 2 pages, got ${doc.getNumberOfPages()}`);
  const rawPdfLatin1 = Buffer.from(new Uint8Array(doc.output('arraybuffer'))).toString('latin1');
  assert.ok(rawPdfLatin1.includes('Page 1 of'));
  assert.ok(rawPdfLatin1.includes('Page 2 of'));
  assert.ok(rawPdfLatin1.includes('0.047 0.161 0.459 rg'));
  assert.equal(rawPdfLatin1.includes('VERIFIED ATTENDANCE SUMMARY'), false);
});

test('buildAttendanceSheetPdf and buildOfficialDepartmentPdf include UZAIR AI STUDIO footer with Google Profile and WhatsApp links', async () => {
  const cleanSettings = { ...demo.settings, accentColor: '#1B3B8C', logoDataUrl: '', universityLogoDataUrl: '' };

  const attSheet = await buildAttendanceSheetPdf(form, records, cleanSettings);
  const attText = Buffer.from(new Uint8Array(attSheet.doc.output('arraybuffer'))).toString('latin1');
  assert.ok(attText.includes('Powered by UZAIR AI STUDIO'));
  assert.ok(attText.includes('+92 343 3885835'));
  assert.ok(attText.includes('https://share.google/LPHpCAd8RWXVvhFr9'));
  assert.ok(attText.includes('https://wa.me/923433885835'));
  assert.ok(attText.includes('0.047 0.161 0.459 rg'));
  assert.equal(attText.includes('0.059 0.239 0.180'), false);
  assert.equal(attText.includes('Prepared & Verified By'), false);

  const recordsPdf = await buildOfficialDepartmentPdf(form, records, cleanSettings);
  const recText = Buffer.from(new Uint8Array(recordsPdf.doc.output('arraybuffer'))).toString('latin1');
  assert.ok(recText.includes('Powered by UZAIR AI STUDIO'));
  assert.ok(recText.includes('+92 343 3885835'));
  assert.ok(recText.includes('https://share.google/LPHpCAd8RWXVvhFr9'));
  assert.ok(recText.includes('https://wa.me/923433885835'));
});



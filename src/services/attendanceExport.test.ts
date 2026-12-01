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

test('buildAttendancePdfDocument produces a valid multi-element Landscape A4 PDF document', async () => {
  const { doc, fileName, model } = await buildAttendancePdfDocument(
    form,
    records,
    { ...demo.settings, logoDataUrl: '', universityLogoDataUrl: '' },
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
});

test('buildAttendanceSheetPdf and buildOfficialDepartmentPdf include UZAIR AI STUDIO footer with Google Profile and WhatsApp links', async () => {
  const cleanSettings = { ...demo.settings, logoDataUrl: '', universityLogoDataUrl: '' };

  const attSheet = await buildAttendanceSheetPdf(form, records, cleanSettings);
  const attText = Buffer.from(new Uint8Array(attSheet.doc.output('arraybuffer'))).toString('latin1');
  assert.ok(attText.includes('Powered by UZAIR AI STUDIO'));
  assert.ok(attText.includes('+92 343 3885835'));
  assert.ok(attText.includes('https://share.google/LPHpCAd8RWXVvhFr9'));
  assert.ok(attText.includes('https://wa.me/923433885835'));

  const recordsPdf = await buildOfficialDepartmentPdf(form, records, cleanSettings);
  const recText = Buffer.from(new Uint8Array(recordsPdf.doc.output('arraybuffer'))).toString('latin1');
  assert.ok(recText.includes('Powered by UZAIR AI STUDIO'));
  assert.ok(recText.includes('+92 343 3885835'));
  assert.ok(recText.includes('https://share.google/LPHpCAd8RWXVvhFr9'));
  assert.ok(recText.includes('https://wa.me/923433885835'));
});


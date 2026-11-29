import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import {
  buildBatchCertificateConfig,
  createDefaultCertificateConfig,
  packageCertificatePdfsToZip,
  resolveBatchCertificateExportPlan,
} from './certificateEngine';
import { resolveBatchVerificationBadgesPlan } from '../services/exports';
import { createDemoWorkspaceData } from '../data/seedData';
import type { FormRecord } from '../types';

test('resolveBatchCertificateExportPlan selects all participants for a specific form and deduplicates PDF filenames', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const baseRecords = demo.records.filter((r) => r.formId === form.id);

  // Add a duplicate participant name in the same form to verify unique PDF names
  const dupRecord: FormRecord = {
    ...baseRecords[0],
    id: 'rec-dup-name-test',
  };

  const plan = resolveBatchCertificateExportPlan({
    form,
    records: [...demo.records, dupRecord],
    settings: demo.settings,
    scope: 'all',
    styleMode: 'nameOnly',
  });

  assert.equal(plan.targetRecords.length, baseRecords.length + 1);
  assert.equal(plan.entries.length, baseRecords.length + 1);
  // Every entry is strictly a .pdf filename and all filenames are unique
  const uniqueNames = new Set(plan.entries.map((e) => e.pdfFileName));
  assert.equal(uniqueNames.size, plan.entries.length);
  for (const entry of plan.entries) {
    assert.ok(entry.pdfFileName.endsWith('_certificate.pdf'));
    assert.equal(entry.record.formId, form.id);
  }
  assert.ok(plan.archiveFileName.endsWith('_certificates_pdf.zip'));
});

test('resolveBatchCertificateExportPlan respects selectedRecordIds and verified scope filters strictly', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const formRecords = demo.records.filter((r) => r.formId === form.id);
  const chosenIds = formRecords.slice(0, 2).map((r) => r.id);

  const selectedPlan = resolveBatchCertificateExportPlan({
    form,
    records: demo.records,
    settings: demo.settings,
    scope: 'selected',
    selectedRecordIds: chosenIds,
  });
  assert.equal(selectedPlan.targetRecords.length, chosenIds.length);
  assert.deepEqual(
    selectedPlan.targetRecords.map((r) => r.id),
    chosenIds
  );

  const verifiedPlan = resolveBatchCertificateExportPlan({
    form,
    records: demo.records,
    settings: demo.settings,
    scope: 'verified',
  });
  assert.ok(verifiedPlan.targetRecords.length > 0);
  assert.ok(verifiedPlan.targetRecords.every((r) => r.status === 'Verified'));
});

test('buildBatchCertificateConfig configures nameOnly, configured, and custom field selections cleanly', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const base = createDefaultCertificateConfig(form, demo.settings);

  const customCfg = buildBatchCertificateConfig(base, 'custom', [
    'participantName',
    'regNo',
    'dateIssued',
  ]);
  const enabledCustomKeys = customCfg.fields.filter((f) => f.enabled).map((f) => f.key);
  assert.deepEqual(enabledCustomKeys.sort(), ['dateIssued', 'participantName', 'regNo']);

  // Empty custom selection falls back safely to participantName
  const fallbackCfg = buildBatchCertificateConfig(base, 'custom', []);
  assert.deepEqual(
    fallbackCfg.fields.filter((f) => f.enabled).map((f) => f.key),
    ['participantName']
  );

  // nameOnly forces only participantName enabled
  const nameOnlyCfg = buildBatchCertificateConfig(customCfg, 'nameOnly');
  assert.deepEqual(
    nameOnlyCfg.fields.filter((f) => f.enabled).map((f) => f.key),
    ['participantName']
  );
});

test('packageCertificatePdfsToZip bundles valid individual PDF binaries into a single readable ZIP archive', async () => {
  const makeSamplePdf = (label: string) => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    doc.text(label, 20, 20);
    return doc.output('arraybuffer');
  };

  const zip = await packageCertificatePdfsToZip([
    { fileName: 'amina_farooq_certificate.pdf', pdfBytes: makeSamplePdf('Amina Farooq') },
    { fileName: 'bilal_ahmed_certificate', pdfBytes: makeSamplePdf('Bilal Ahmed') },
  ]);

  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  const reopened = await JSZip.loadAsync(zipBytes);
  const fileNames = Object.keys(reopened.files).sort();

  assert.deepEqual(fileNames, [
    'amina_farooq_certificate.pdf',
    'bilal_ahmed_certificate.pdf',
  ]);

  for (const name of fileNames) {
    const pdfBytes = await reopened.files[name].async('uint8array');
    const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
    assert.equal(header, '%PDF-', `${name} must contain a valid PDF binary header`);
  }

  await assert.rejects(() => packageCertificatePdfsToZip([]), /No certificate PDFs provided/);
});

test('resolveBatchVerificationBadgesPlan creates unique PNG and PDF badge filenames and ZIP archive names', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const baseRecords = demo.records.filter((r) => r.formId === form.id);
  const dupRecord: FormRecord = {
    ...baseRecords[0],
    id: 'rec-dup-badge-test',
  };

  const bothPlan = resolveBatchVerificationBadgesPlan(form, [...baseRecords, dupRecord], 'both');
  assert.equal(bothPlan.entries.length, baseRecords.length + 1);
  assert.ok(bothPlan.archiveFileName.endsWith('_verification_badges.zip'));
  const uniquePngs = new Set(bothPlan.entries.map((e) => e.pngFileName));
  const uniquePdfs = new Set(bothPlan.entries.map((e) => e.pdfFileName));
  assert.equal(uniquePngs.size, bothPlan.entries.length);
  assert.equal(uniquePdfs.size, bothPlan.entries.length);

  const pngPlan = resolveBatchVerificationBadgesPlan(form, baseRecords, 'png');
  assert.ok(pngPlan.archiveFileName.endsWith('_verification_badges_png.zip'));
  const pdfPlan = resolveBatchVerificationBadgesPlan(form, baseRecords, 'pdf');
  assert.ok(pdfPlan.archiveFileName.endsWith('_verification_badges_pdf.zip'));
});


import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCertificateTextTransform,
  applyDetectedTemplateToConfig,
  auditParticipantsForCertificates,
  buildCertificateIssuanceRegisterCsv,
  computeCertificateCanvasSize,
  computeCertificatePdfPageSpec,
  createDefaultCertificateConfig,
  detectCertificateNameSlotFromPixels,
  evaluateNamePlacementClearanceFromPixels,
  extractInkPaletteFromPixels,
  extractPrimaryInkColorFromPixels,
  findCertificateLayerAtPoint,
  formatCertificateFileName,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  removeCertificateTemplateFromConfig,
  snapCertificateCoordinate,
} from './certificateEngine';
import { createDemoWorkspaceData } from '../data/seedData';

function createPixelBuffer(
  width: number,
  height: number,
  bg: [number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = bg[0];
    buf[i * 4 + 1] = bg[1];
    buf[i * 4 + 2] = bg[2];
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

function paintRect(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0Pct: number,
  y0Pct: number,
  x1Pct: number,
  y1Pct: number,
  rgb: [number, number, number]
): void {
  const x0 = Math.max(0, Math.floor((x0Pct / 100) * width));
  const x1 = Math.min(width, Math.ceil((x1Pct / 100) * width));
  const y0 = Math.max(0, Math.floor((y0Pct / 100) * height));
  const y1 = Math.min(height, Math.ceil((y1Pct / 100) * height));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = rgb[0];
      buf[idx + 1] = rgb[1];
      buf[idx + 2] = rgb[2];
      buf[idx + 3] = 255;
    }
  }
}

test('detectCertificateNameSlotFromPixels finds explicit underline and places name cleanly above it without overlapping text', () => {
  const W = 320;
  const H = 226;
  const paper: [number, number, number] = [252, 250, 244];
  const navyInk: [number, number, number] = [16, 36, 78];
  const goldInk: [number, number, number] = [176, 132, 48];
  const buf = createPixelBuffer(W, H, paper);

  // Outer ornamental frame
  paintRect(buf, W, H, 0, 0, 100, 4, navyInk);
  paintRect(buf, W, H, 0, 96, 100, 100, navyInk);
  paintRect(buf, W, H, 0, 0, 4, 100, navyInk);
  paintRect(buf, W, H, 96, 0, 100, 100, navyInk);

  // Header title ("CERTIFICATE OF ACHIEVEMENT") and lead-in ("This certificate is proudly presented to")
  paintRect(buf, W, H, 22, 16, 78, 25, navyInk);
  paintRect(buf, W, H, 30, 32, 70, 36, navyInk);

  // Blank name filling zone from y=36% to y=55% with horizontal gold underline at y=55%..56%
  paintRect(buf, W, H, 20, 55, 80, 56, goldInk);

  // Body description and dual signature lines below
  paintRect(buf, W, H, 24, 65, 76, 71, navyInk);
  paintRect(buf, W, H, 18, 83, 40, 84, navyInk);
  paintRect(buf, W, H, 60, 83, 82, 84, navyInk);

  const slot = detectCertificateNameSlotFromPixels(buf, W, H);
  assert.equal(slot.method, 'underline');
  assert.equal(slot.confidence, 'high');
  assert.ok(slot.x >= 46 && slot.x <= 54, `Expected centered x near 50%, got ${slot.x}`);
  assert.ok(
    slot.y > 40 && slot.y < 54.5,
    `Expected name strictly between header (36%) and underline (55%), got ${slot.y}`
  );

  // Verify zero ink overlap at detected position
  const clearance = evaluateNamePlacementClearanceFromPixels(buf, W, H, {
    x: slot.x,
    y: slot.y,
    maxWidth: slot.maxWidth,
    fontSize: slot.fontSize,
    align: 'center',
  });
  assert.equal(clearance.isClear, true);
  assert.equal(clearance.status, 'clear');

  // Verify moving the name onto the printed header triggers overlap warning
  const overlapCheck = evaluateNamePlacementClearanceFromPixels(buf, W, H, {
    x: 50,
    y: 20,
    maxWidth: 60,
    fontSize: 64,
    align: 'center',
  });
  assert.equal(overlapCheck.isClear, false);
  assert.equal(overlapCheck.status, 'overlap');
});

test('detectCertificateNameSlotFromPixels finds clean blank band when certificate has no underline', () => {
  const W = 320;
  const H = 226;
  const buf = createPixelBuffer(W, H, [255, 255, 255]);
  const emerald: [number, number, number] = [14, 78, 58];

  // Top title + lead-in down to y=41%
  paintRect(buf, W, H, 20, 14, 80, 24, emerald);
  paintRect(buf, W, H, 28, 35, 72, 40, emerald);

  // Clean blank band between y=40% and y=58% (NO underline)
  // Body description starting at y=59%
  paintRect(buf, W, H, 20, 59, 80, 68, emerald);
  paintRect(buf, W, H, 22, 82, 78, 86, emerald);

  const slot = detectCertificateNameSlotFromPixels(buf, W, H);
  assert.equal(slot.method, 'blank-band');
  assert.equal(slot.confidence, 'high');
  assert.ok(
    slot.y >= 44 && slot.y <= 54,
    `Expected vertical center inside blank band [40..58], got ${slot.y}`
  );

  const clearance = evaluateNamePlacementClearanceFromPixels(buf, W, H, {
    x: slot.x,
    y: slot.y,
    maxWidth: slot.maxWidth,
    fontSize: slot.fontSize,
    align: 'center',
  });
  assert.equal(clearance.status, 'clear');
});

test('detectCertificateNameSlotFromPixels shifts horizontal center away from thick left decorative ribbon', () => {
  const W = 320;
  const H = 226;
  const buf = createPixelBuffer(W, H, [255, 255, 255]);
  const navy: [number, number, number] = [15, 23, 42];

  // Solid left decorative ribbon covering 0%..26% of width
  paintRect(buf, W, H, 0, 0, 26, 100, navy);

  // Text & underline inside right content column (34%..92%)
  paintRect(buf, W, H, 36, 16, 88, 24, navy);
  paintRect(buf, W, H, 40, 32, 84, 36, navy);
  paintRect(buf, W, H, 36, 56, 88, 57, navy);
  paintRect(buf, W, H, 38, 66, 86, 73, navy);

  const slot = detectCertificateNameSlotFromPixels(buf, W, H);
  assert.equal(slot.method, 'underline');
  assert.ok(
    slot.x >= 58 && slot.x <= 66,
    `Expected center X shifted right to ~62% for left-ribbon layout, got ${slot.x}`
  );
});

test('dark-background certificate detects light gold ink and clean blank name slot', () => {
  const W = 320;
  const H = 226;
  const darkBg: [number, number, number] = [15, 23, 42];
  const goldText: [number, number, number] = [234, 210, 148];
  const buf = createPixelBuffer(W, H, darkBg);

  paintRect(buf, W, H, 20, 15, 80, 25, goldText);
  paintRect(buf, W, H, 28, 34, 72, 38, goldText);
  paintRect(buf, W, H, 22, 60, 78, 69, goldText);

  const ink = extractPrimaryInkColorFromPixels(buf);
  const r = parseInt(ink.slice(1, 3), 16);
  const g = parseInt(ink.slice(3, 5), 16);
  const b = parseInt(ink.slice(5, 7), 16);
  assert.ok(r > 180 && g > 160, `Expected light gold/ivory ink on dark background, got ${ink}`);

  const slot = detectCertificateNameSlotFromPixels(buf, W, H);
  assert.equal(slot.method, 'blank-band');
  assert.ok(slot.y >= 44 && slot.y <= 54, `Expected blank band near 49%, got ${slot.y}`);
});

test('template guards, applyDetectedTemplateToConfig, removeCertificateTemplateFromConfig, and aspect sizing behave deterministically', () => {
  const demo = createDemoWorkspaceData();
  const baseCfg = createDefaultCertificateConfig(demo.forms[0], demo.settings);

  // Without uploaded template, certificates must remain disabled
  assert.equal(hasUploadedCertificateTemplate(baseCfg), false);
  const normalizedEmpty = normalizeCertificateConfig({ ...baseCfg, enabled: true });
  assert.equal(normalizedEmpty.enabled, false);
  assert.equal(normalizedEmpty.autoSendOnSubmit, false);

  // Applying an uploaded & analyzed template saves it, enables certificates, and snaps Candidate Name
  const uploadedCfg = applyDetectedTemplateToConfig(baseCfg, {
    templateDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    templateFileName: 'workshop-certificate.png',
    width: 2000,
    height: 1414,
    primaryInkColor: '#1B3B8C',
    nameSlot: {
      x: 51.2,
      y: 48.6,
      maxWidth: 64,
      fontSize: 66,
      method: 'underline',
      confidence: 'high',
      clearHeightPct: 14.5,
      lineY: 55.2,
    },
  });

  assert.equal(hasUploadedCertificateTemplate(uploadedCfg), true);
  assert.equal(uploadedCfg.enabled, true);
  assert.equal(uploadedCfg.templateFileName, 'workshop-certificate.png');
  const nameField = uploadedCfg.fields.find((f) => f.key === 'participantName')!;
  assert.equal(nameField.x, 51.2);
  assert.equal(nameField.y, 48.6);
  assert.equal(nameField.fontSize, 66);
  assert.equal(nameField.color, '#1B3B8C');

  // Removing template cleanly disables certificates and clears metadata
  const removedCfg = removeCertificateTemplateFromConfig(uploadedCfg);
  assert.equal(hasUploadedCertificateTemplate(removedCfg), false);
  assert.equal(removedCfg.enabled, false);
  assert.equal(removedCfg.templateDataUrl, '');
  assert.equal(removedCfg.detectedNameSlot, undefined);

  // Aspect ratio preservation for landscape, portrait, and 16:9 uploads
  const landscape = computeCertificateCanvasSize(2000, 1414);
  assert.equal(landscape.width, 1600);
  assert.equal(landscape.height, 1131);

  const portrait = computeCertificateCanvasSize(1414, 2000);
  assert.equal(portrait.height, 1600);
  assert.equal(portrait.width, 1131);

  const portraitPdf = computeCertificatePdfPageSpec(portrait.width, portrait.height);
  assert.equal(portraitPdf.orientation, 'portrait');
  assert.equal(portraitPdf.format[1], 297);
});

test('applyCertificateTextTransform converts original, smart Title Case, UPPERCASE, and lowercase accurately', () => {
  assert.equal(applyCertificateTextTransform('  muhammad ali al-qureshi ', 'title'), 'Muhammad Ali Al-Qureshi');
  assert.equal(applyCertificateTextTransform("o'connor smith", 'title'), "O'Connor Smith");
  assert.equal(applyCertificateTextTransform('Zainab Tariq', 'upper'), 'ZAINAB TARIQ');
  assert.equal(applyCertificateTextTransform('ZAINAB TARIQ', 'lower'), 'zainab tariq');
  assert.equal(applyCertificateTextTransform('  Dr. Bilal  ', 'original'), 'Dr. Bilal');
});

test('extractInkPaletteFromPixels extracts multiple distinct ink colors from uploaded certificate artwork', () => {
  const W = 200;
  const H = 140;
  const buf = createPixelBuffer(W, H, [252, 250, 245]);
  paintRect(buf, W, H, 10, 10, 90, 22, [20, 42, 92]); // deep navy
  paintRect(buf, W, H, 20, 50, 80, 56, [186, 134, 34]); // warm gold
  paintRect(buf, W, H, 25, 72, 75, 80, [16, 108, 72]); // emerald accent

  const palette = extractInkPaletteFromPixels(buf, '#0F172A', 5);
  assert.ok(palette.length >= 2, `Expected at least 2 distinct swatches, got ${palette.length}`);
  assert.ok(
    palette.every((hex) => /^#[0-9A-F]{6}$/.test(hex)),
    `Expected valid uppercase hex swatches, got ${JSON.stringify(palette)}`
  );
  // Ensure distinct colors (no exact duplicates)
  assert.equal(new Set(palette).size, palette.length);
});

test('formatCertificateFileName supports all patterns and guarantees collision-free deduplication', () => {
  const used = new Set<string>();
  const f1 = formatCertificateFileName({
    participantName: 'Ayesha Khan',
    regNo: 'FA22-BCS-014',
    certificateId: 'CS-CERT-1001',
    index: 0,
    pattern: 'reg_name',
    usedNames: used,
  });
  assert.equal(f1, 'fa22_bcs_014_ayesha_khan_certificate');

  const f1Dup = formatCertificateFileName({
    participantName: 'Ayesha Khan',
    regNo: 'FA22-BCS-014',
    certificateId: 'CS-CERT-1001',
    index: 1,
    pattern: 'reg_name',
    usedNames: used,
  });
  assert.equal(f1Dup, 'fa22_bcs_014_ayesha_khan_certificate_2');

  const fIdx = formatCertificateFileName({
    participantName: 'Bilal Ahmed',
    index: 4,
    pattern: 'index_name',
  });
  assert.equal(fIdx, '005_bilal_ahmed_certificate');

  const fCert = formatCertificateFileName({
    participantName: 'Bilal Ahmed',
    certificateId: 'CS-2026-099',
    index: 0,
    pattern: 'name_certid',
  });
  assert.equal(fCert, 'bilal_ahmed_cs_2026_099');
});

test('snapCertificateCoordinate magnetically snaps near 50% center and asymmetric detected slot center', () => {
  const centerSnap = snapCertificateCoordinate(50.7, 48.3);
  assert.equal(centerSnap.x, 50);
  assert.equal(centerSnap.snapXGuidePct, 50);

  const freeMove = snapCertificateCoordinate(37.4, 62.2);
  assert.equal(freeMove.x, 37.4);
  assert.equal(freeMove.snapXGuidePct, null);

  const slotSnap = snapCertificateCoordinate(61.5, 48.0, {
    x: 62.2,
    y: 48.0,
    maxWidth: 55,
    fontSize: 60,
    method: 'underline',
    confidence: 'high',
    clearHeightPct: 14,
  });
  assert.equal(slotSnap.x, 62.2);
  assert.equal(slotSnap.snapXGuidePct, 62.2);
});

test('findCertificateLayerAtPoint resolves custom layers, built-in fields, and media overlays in z-order', () => {
  const demo = createDemoWorkspaceData();
  const baseCfg = createDefaultCertificateConfig(demo.forms[0], demo.settings);
  const cfg = normalizeCertificateConfig({
    ...baseCfg,
    templateDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    enabled: true,
    customLayers: [
      {
        id: 'custom_role',
        label: 'Role',
        sourceType: 'staticText',
        staticText: 'Best Presenter',
        enabled: true,
        x: 50,
        y: 66,
        fontSize: 30,
        fontWeight: '700',
        color: '#0F172A',
        fontFamily: '"Cormorant Garamond", Georgia, serif',
        align: 'center',
        maxWidth: 40,
      },
    ],
    stampOverlay: {
      enabled: true,
      x: 82,
      y: 80,
      widthPct: 12,
      opacity: 0.9,
    },
  });

  const nameField = cfg.fields.find((f) => f.key === 'participantName')!;
  assert.equal(findCertificateLayerAtPoint(nameField.x, nameField.y, cfg), 'participantName');
  assert.equal(findCertificateLayerAtPoint(50, 66, cfg), 'custom_role');
  assert.equal(findCertificateLayerAtPoint(82, 80, cfg), 'stamp');
  assert.equal(findCertificateLayerAtPoint(10, 10, cfg), null);
});

test('auditParticipantsForCertificates and buildCertificateIssuanceRegisterCsv audit quality and produce valid register CSV', () => {
  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const cfg = normalizeCertificateConfig({
    ...createDefaultCertificateConfig(form, demo.settings),
    templateDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    enabled: true,
  });
  const nameField = cfg.fields.find((f) => f.key === 'participantName')!;
  nameField.textTransform = 'title';

  const sampleRecords = [
    {
      id: 'rec-1',
      formId: form.id,
      status: 'Verified' as const,
      submittedAt: '2026-05-01T10:00:00.000Z',
      syncState: 'Synced' as const,
      certificateStatus: 'Sent' as const,
      certificateSentAt: '2026-05-02T12:00:00.000Z',
      data: {
        [cfg.nameFieldId]: 'muhammad hamza tariq qureshi',
        [cfg.emailFieldId]: 'hamza@university.edu',
        [cfg.regFieldId]: 'FA22-BCS-001',
      },
    },
    {
      id: 'rec-2',
      formId: form.id,
      status: 'Pending' as const,
      submittedAt: '2026-05-01T10:05:00.000Z',
      syncState: 'Synced' as const,
      data: {
        [cfg.nameFieldId]: 'SARA ALI',
        [cfg.emailFieldId]: 'invalid-email',
        [cfg.regFieldId]: 'FA22-BCS-002',
      },
    },
    {
      id: 'rec-3',
      formId: form.id,
      status: 'Verified' as const,
      submittedAt: '2026-05-01T10:10:00.000Z',
      syncState: 'Synced' as const,
      data: {
        [cfg.nameFieldId]: 'SARA ALI',
        [cfg.emailFieldId]: 'sara2@university.edu',
        [cfg.regFieldId]: 'FA22-BCS-003',
      },
    },
  ];

  const audit = auditParticipantsForCertificates({ records: sampleRecords, config: cfg });
  assert.equal(audit.total, 3);
  assert.equal(audit.verifiedCount, 2);
  assert.equal(audit.sentCount, 1);
  assert.equal(audit.pendingCount, 2);
  assert.equal(audit.validEmailCount, 2);
  assert.equal(audit.missingEmailCount, 1);
  assert.equal(audit.duplicateNameCount, 1);
  assert.equal(audit.inconsistentCaseCount, 3);
  assert.equal(audit.longestName?.name, 'muhammad hamza tariq qureshi');
  assert.equal(audit.shortestName?.name, 'SARA ALI');

  const csv = buildCertificateIssuanceRegisterCsv({
    form,
    records: sampleRecords,
    config: cfg,
    settings: demo.settings,
    origin: 'https://portal.example.edu',
  });
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /"Certificate ID"/);
  assert.match(lines[1], /"Muhammad Hamza Tariq Qureshi"/);
  assert.match(lines[1], /"Sent"/);
  assert.match(lines[2], /"Sara Ali"/);
  assert.match(lines[1], /https:\/\/portal\.example\.edu\//);
});


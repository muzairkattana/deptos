import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDetectedTemplateToConfig,
  computeCertificateCanvasSize,
  computeCertificatePdfPageSpec,
  createDefaultCertificateConfig,
  detectCertificateNameSlotFromPixels,
  evaluateNamePlacementClearanceFromPixels,
  extractPrimaryInkColorFromPixels,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
  removeCertificateTemplateFromConfig,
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDesktopSidebarMetrics,
  resolveMobileDockMetrics,
} from './sidebarLayout.ts';

test('resolveDesktopSidebarMetrics adapts cleanly across split-pane, laptop, standard, and widescreen viewports', () => {
  const split = resolveDesktopSidebarMetrics(900, 760, false);
  assert.equal(split.tier, 'split');
  assert.equal(split.widthPx, 196);
  assert.equal(split.compactHeight, false);

  const laptopShort = resolveDesktopSidebarMetrics(1024, 640, false);
  assert.equal(laptopShort.tier, 'laptop');
  assert.equal(laptopShort.widthPx, 208);
  assert.equal(laptopShort.compactHeight, true);

  const standard = resolveDesktopSidebarMetrics(1440, 900, false);
  assert.equal(standard.tier, 'standard');
  assert.equal(standard.widthPx, 220);
  assert.equal(standard.compactHeight, false);

  const standardCollapsed = resolveDesktopSidebarMetrics(1440, 900, true);
  assert.equal(standardCollapsed.widthPx, 64);

  const wide = resolveDesktopSidebarMetrics(1920, 1080, false);
  assert.equal(wide.tier, 'wide');
  assert.equal(wide.widthPx, 232);

  const wideCollapsed = resolveDesktopSidebarMetrics(1920, 1080, true);
  assert.equal(wideCollapsed.widthPx, 68);
});

test('resolveMobileDockMetrics scales icon-only single-row bottom dock across very-small, standard, large phones, and tablets', () => {
  const verySmall = resolveMobileDockMetrics(320);
  assert.equal(verySmall.tier, 'very-small');
  assert.equal(verySmall.singleRowFlex, true);
  assert.equal(verySmall.iconOnly, true);
  assert.equal(verySmall.buttonHeightPx, 42);
  assert.equal(verySmall.iconSizePx, 19);

  const smallPhone = resolveMobileDockMetrics(390);
  assert.equal(smallPhone.tier, 'small-phone');
  assert.equal(smallPhone.maxWidthPx, 396);
  assert.equal(smallPhone.buttonHeightPx, 46);
  assert.equal(smallPhone.iconSizePx, 21);

  const largePhone = resolveMobileDockMetrics(430);
  assert.equal(largePhone.tier, 'large-phone');
  assert.equal(largePhone.maxWidthPx, 444);
  assert.equal(largePhone.buttonHeightPx, 48);
  assert.equal(largePhone.iconSizePx, 22);

  const tablet = resolveMobileDockMetrics(768);
  assert.equal(tablet.tier, 'tablet');
  assert.equal(tablet.maxWidthPx, 520);
  assert.equal(tablet.buttonHeightPx, 52);
  assert.equal(tablet.iconSizePx, 23);
});

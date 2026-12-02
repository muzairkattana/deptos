export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'deptos_desktop_sidebar_collapsed_v1';

export interface DesktopSidebarMetrics {
  widthPx: number;
  compactHeight: boolean;
  tier: 'split' | 'laptop' | 'standard' | 'wide';
}

/**
 * Computes proportional desktop sidebar width and vertical density across all desktop screen sizes:
 * - Split-pane / small desktop (790px–1023px): 196px expanded / 64px collapsed
 * - Compact laptop (1024px–1279px): 208px expanded / 64px collapsed
 * - Standard laptop/desktop (1280px–1535px): 220px expanded / 64px collapsed
 * - Full HD / Ultrawide (>= 1536px): 232px expanded / 68px collapsed
 */
export function resolveDesktopSidebarMetrics(
  viewportWidth: number,
  viewportHeight: number,
  collapsed: boolean
): DesktopSidebarMetrics {
  const safeW = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 1440;
  const safeH = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 900;

  let tier: DesktopSidebarMetrics['tier'] = 'standard';
  let expandedWidth = 220;
  let collapsedWidth = 64;

  if (safeW < 1024) {
    tier = 'split';
    expandedWidth = 196;
  } else if (safeW < 1280) {
    tier = 'laptop';
    expandedWidth = 208;
  } else if (safeW < 1536) {
    tier = 'standard';
    expandedWidth = 220;
  } else {
    tier = 'wide';
    expandedWidth = 232;
    collapsedWidth = 68;
  }

  return {
    widthPx: collapsed ? collapsedWidth : expandedWidth,
    compactHeight: safeH > 0 && safeH <= 720,
    tier,
  };
}

export function readStoredSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveStoredSidebarCollapsed(collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage restriction
  }
}

export interface MobileDockMetrics {
  tier: 'very-small' | 'small-phone' | 'large-phone' | 'tablet';
  maxWidthPx: number | null;
  buttonHeightPx: number;
  iconSizePx: number;
  iconOnly: true;
  singleRowFlex: true;
}

/**
 * Computes ergonomic single-row icon-only floating bottom dock proportions across all mobile & tablet viewports:
 * - Very small phones (< 360px, e.g., 320px iPhone SE / mini Android)
 * - Standard phones (360px–429px, e.g., 375px / 390px / 412px)
 * - Large phones (430px–639px, e.g., 430px Pro Max / Ultra)
 * - Tablets (>= 640px, e.g., 768px iPad / 820px / 1024px touch tablet)
 */
export function resolveMobileDockMetrics(viewportWidth: number): MobileDockMetrics {
  const safeW = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 390;
  if (safeW < 360) {
    return {
      tier: 'very-small',
      maxWidthPx: null,
      buttonHeightPx: 42,
      iconSizePx: 19,
      iconOnly: true,
      singleRowFlex: true,
    };
  }
  if (safeW < 430) {
    return {
      tier: 'small-phone',
      maxWidthPx: 396,
      buttonHeightPx: 46,
      iconSizePx: 21,
      iconOnly: true,
      singleRowFlex: true,
    };
  }
  if (safeW < 640) {
    return {
      tier: 'large-phone',
      maxWidthPx: 444,
      buttonHeightPx: 48,
      iconSizePx: 22,
      iconOnly: true,
      singleRowFlex: true,
    };
  }
  return {
    tier: 'tablet',
    maxWidthPx: 520,
    buttonHeightPx: 52,
    iconSizePx: 23,
    iconOnly: true,
    singleRowFlex: true,
  };
}


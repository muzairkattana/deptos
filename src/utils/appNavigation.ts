import type { TabId } from '../types';

export const EXIT_CONFIRM_WINDOW_MS = 2200;

export interface NavigationHistoryEntry {
  kind: 'tab' | 'student-portal' | 'login-section';
  tab?: TabId;
  loginSection?: 'university' | 'department' | 'society' | 'staff';
}

export interface OverlayCloseDescriptor {
  id: string;
  isOpen: boolean;
  close: () => void;
}

export interface BackActionResolution {
  action:
    | 'close-overlay'
    | 'close-student-portal'
    | 'pop-tab'
    | 'return-home'
    | 'pop-login-section'
    | 'confirm-exit'
    | 'allow-exit';
  overlayId?: string;
  nextTab?: TabId;
  nextLoginSection?: 'university' | 'department' | 'society' | 'staff';
  message?: string;
}

const VALID_TABS = new Set<TabId>([
  'university',
  'home',
  'forms',
  'records',
  'attendance',
  'queries',
  'tools',
  'logs',
  'settings',
]);

export function isValidTabId(value: string | null | undefined): value is TabId {
  return Boolean(value && VALID_TABS.has(value as TabId));
}

export function parseTabFromHash(hash: string): TabId | null {
  const clean = String(hash || '').replace(/^#/, '').trim().toLowerCase();
  if (!clean) return null;
  const tabCandidate = clean.split('/')[0].split('?')[0];
  return isValidTabId(tabCandidate) ? tabCandidate : null;
}

export function buildHashUrl(params: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  const normalizedHash = params.hash
    ? params.hash.startsWith('#')
      ? params.hash
      : `#${params.hash}`
    : '';
  return `${params.pathname || '/'}${params.search || ''}${normalizedHash}`;
}

/**
 * Pushes a tab onto the bounded in-app back stack while preventing duplicate
 * consecutive entries and keeping memory bounded.
 */
export function pushTabToHistory(
  stack: ReadonlyArray<TabId>,
  previousTab: TabId,
  nextTab: TabId,
  maxEntries = 30
): TabId[] {
  if (previousTab === nextTab) return [...stack];
  const next = [...stack];
  if (next[next.length - 1] !== previousTab) {
    next.push(previousTab);
  }
  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
}

/**
 * Resolves the exact enterprise back-button behavior (Android hardware back,
 * browser Back button, and header Back button):
 * 1. Closes the topmost open overlay/modal/drawer first (LIFO).
 * 2. Closes the Student Self-Service Portal if open.
 * 3. Pops the previous visited tab from the back stack.
 * 4. If no history exists but user isn't on the default landing tab (`home`), returns Home.
 * 5. At the root screen: first press warns "Press back again to exit",
 *    second press within `exitWindowMs` allows the browser to exit naturally.
 */
export function resolveBackNavigation(params: {
  openOverlayIds: ReadonlyArray<string>;
  studentPortalOpen: boolean;
  isAuthenticatedWorkspace: boolean;
  activeTab: TabId;
  landingTab: TabId;
  tabHistory: ReadonlyArray<TabId>;
  loginSectionHistory: ReadonlyArray<'university' | 'department' | 'society' | 'staff'>;
  lastExitPromptAt: number;
  now?: number;
  exitWindowMs?: number;
}): BackActionResolution {
  const now = params.now ?? Date.now();
  const exitWindowMs = params.exitWindowMs ?? EXIT_CONFIRM_WINDOW_MS;

  // 1. Always close the topmost open modal/drawer/search overlay first
  if (params.openOverlayIds.length > 0) {
    return {
      action: 'close-overlay',
      overlayId: params.openOverlayIds[params.openOverlayIds.length - 1],
    };
  }

  // 2. Close Student Self-Service Portal back to where it was opened
  if (params.studentPortalOpen) {
    return { action: 'close-student-portal' };
  }

  // 3. Unauthenticated login screen back stack (Dept/Staff -> University -> double-back exit)
  if (!params.isAuthenticatedWorkspace) {
    if (params.loginSectionHistory.length > 0) {
      return {
        action: 'pop-login-section',
        nextLoginSection: params.loginSectionHistory[params.loginSectionHistory.length - 1],
      };
    }
    if (params.lastExitPromptAt > 0 && now - params.lastExitPromptAt <= exitWindowMs) {
      return { action: 'allow-exit' };
    }
    return {
      action: 'confirm-exit',
      message: 'Press back again to exit',
    };
  }

  // 4. Pop the exact previous tab the user navigated from
  for (let i = params.tabHistory.length - 1; i >= 0; i--) {
    const candidate = params.tabHistory[i];
    if (candidate && candidate !== params.activeTab) {
      return { action: 'pop-tab', nextTab: candidate };
    }
  }

  // 5. Fallback to landing/home tab before ever offering exit
  if (params.activeTab !== params.landingTab) {
    return { action: 'return-home', nextTab: params.landingTab };
  }

  // 6. Double-back-to-exit guard on root home screen
  if (params.lastExitPromptAt > 0 && now - params.lastExitPromptAt <= exitWindowMs) {
    return { action: 'allow-exit' };
  }
  return {
    action: 'confirm-exit',
    message: 'Press back again to exit',
  };
}

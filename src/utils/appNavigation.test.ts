import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHashUrl,
  EXIT_CONFIRM_WINDOW_MS,
  parseTabFromHash,
  pushTabToHistory,
  resolveBackNavigation,
} from './appNavigation';

test('parseTabFromHash and buildHashUrl preserve query parameters safely', () => {
  assert.equal(parseTabFromHash('#records'), 'records');
  assert.equal(parseTabFromHash('#Forms'), 'forms');
  assert.equal(parseTabFromHash('#unknown-tab'), null);
  assert.equal(
    buildHashUrl({ pathname: '/', search: '?org=dept-cs', hash: 'attendance' }),
    '/?org=dept-cs#attendance'
  );
});

test('pushTabToHistory records previous tab without duplicates and bounds size', () => {
  let stack = pushTabToHistory([], 'home', 'forms');
  stack = pushTabToHistory(stack, 'forms', 'records');
  stack = pushTabToHistory(stack, 'records', 'records'); // no-op
  assert.deepEqual(stack, ['home', 'forms']);

  for (let i = 0; i < 40; i++) {
    stack = pushTabToHistory(stack, i % 2 === 0 ? 'forms' : 'records', i % 2 === 0 ? 'records' : 'forms', 10);
  }
  assert.equal(stack.length, 10);
});

test('resolveBackNavigation closes topmost overlay first, then student portal, then previous tab, then home', () => {
  assert.deepEqual(
    resolveBackNavigation({
      openOverlayIds: ['export-sheet', 'search'],
      studentPortalOpen: true,
      isAuthenticatedWorkspace: true,
      activeTab: 'records',
      landingTab: 'home',
      tabHistory: ['home', 'forms'],
      loginSectionHistory: [],
      lastExitPromptAt: 0,
    }),
    { action: 'close-overlay', overlayId: 'search' }
  );

  assert.deepEqual(
    resolveBackNavigation({
      openOverlayIds: [],
      studentPortalOpen: true,
      isAuthenticatedWorkspace: false,
      activeTab: 'home',
      landingTab: 'home',
      tabHistory: [],
      loginSectionHistory: [],
      lastExitPromptAt: 0,
    }),
    { action: 'close-student-portal' }
  );

  assert.deepEqual(
    resolveBackNavigation({
      openOverlayIds: [],
      studentPortalOpen: false,
      isAuthenticatedWorkspace: true,
      activeTab: 'records',
      landingTab: 'home',
      tabHistory: ['home', 'forms'],
      loginSectionHistory: [],
      lastExitPromptAt: 0,
    }),
    { action: 'pop-tab', nextTab: 'forms' }
  );

  assert.deepEqual(
    resolveBackNavigation({
      openOverlayIds: [],
      studentPortalOpen: false,
      isAuthenticatedWorkspace: true,
      activeTab: 'settings',
      landingTab: 'home',
      tabHistory: [],
      loginSectionHistory: [],
      lastExitPromptAt: 0,
    }),
    { action: 'return-home', nextTab: 'home' }
  );
});

test('resolveBackNavigation enforces double-back-to-exit at root Home and Login screens', () => {
  const first = resolveBackNavigation({
    openOverlayIds: [],
    studentPortalOpen: false,
    isAuthenticatedWorkspace: true,
    activeTab: 'home',
    landingTab: 'home',
    tabHistory: [],
    loginSectionHistory: [],
    lastExitPromptAt: 0,
    now: 10_000,
  });
  assert.equal(first.action, 'confirm-exit');

  const secondQuick = resolveBackNavigation({
    openOverlayIds: [],
    studentPortalOpen: false,
    isAuthenticatedWorkspace: true,
    activeTab: 'home',
    landingTab: 'home',
    tabHistory: [],
    loginSectionHistory: [],
    lastExitPromptAt: 10_000,
    now: 11_000,
  });
  assert.equal(secondQuick.action, 'allow-exit');

  const secondLate = resolveBackNavigation({
    openOverlayIds: [],
    studentPortalOpen: false,
    isAuthenticatedWorkspace: true,
    activeTab: 'home',
    landingTab: 'home',
    tabHistory: [],
    loginSectionHistory: [],
    lastExitPromptAt: 10_000,
    now: 10_000 + EXIT_CONFIRM_WINDOW_MS + 500,
  });
  assert.equal(secondLate.action, 'confirm-exit');

  const loginBack = resolveBackNavigation({
    openOverlayIds: [],
    studentPortalOpen: false,
    isAuthenticatedWorkspace: false,
    activeTab: 'home',
    landingTab: 'home',
    tabHistory: [],
    loginSectionHistory: ['university'],
    lastExitPromptAt: 0,
  });
  assert.deepEqual(loginBack, { action: 'pop-login-section', nextLoginSection: 'university' });
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { createNativeSessionNavigationEngine } = jiti('../../lib/native-session-navigation-engine.ts');

const storeSrc = fs.readFileSync(path.join(__dirname, '../../lib/sidebar-decorations-store.ts'), 'utf8');
assert.doesNotMatch(storeSrc, /win\.__PI_ENH_SESSION_NAVIGATION_ENGINE__\?\.handleGlobalEscapeKey/);
assert.doesNotMatch(storeSrc, /__PI_ENH_HANDLE_GLOBAL_ESCAPE_KEY__/);
const navEng = createNativeSessionNavigationEngine();

test('global Escape leaves native Settings and its nested dialogs to their owner', () => {
  const calls = [];
  const document = {
    querySelector(selector) {
      calls.push(selector);
      if (selector === '[data-pi-native-session-menu="true"]') return null;
      if (selector === '.settings-dialog-backdrop') {
        return { click() { assert.fail('must not close native Settings'); } };
      }
      assert.fail(`unexpected overlay inspection after Settings backdrop: ${selector}`);
    },
  };
  let prevented = false;
  navEng.handleGlobalEscapeKey(
    { key: 'Escape', preventDefault() { prevented = true; } },
    {
      document,
      isPluginEnabled: () => false,
      setSessionBatchMode() {},
      isBatchMode: () => false,
      getZoomDialog: () => null,
      closeComposerImageZoomModal() {},
      clearUsageDashboardModal: () => false,
      hasOpenAnnotationEditor: () => false,
      closeAnnotationEditor() {},
      closeActiveOverlay: () => false,
      closeNativeQuoteSelectionToolbar: () => false,
      hideAllTooltipsIfAny: () => false,
    },
  );
  assert.equal(prevented, false);
  assert.deepEqual(calls, ['.settings-dialog-backdrop']);
});

test('global Escape clears active image zoom dialog after Settings guard', () => {
  let closed = 0, stopped = 0;
  navEng.handleGlobalEscapeKey(
    { key: 'Escape', preventDefault() {}, stopPropagation() { stopped++; }, stopImmediatePropagation() {} },
    {
      document: { querySelector: () => null },
      isPluginEnabled: () => true,
      setSessionBatchMode() {},
      isBatchMode: () => false,
      getZoomDialog: () => ({ open: true, querySelector: () => null }),
      closeComposerImageZoomModal() { closed++; },
      clearUsageDashboardModal: () => false,
      hasOpenAnnotationEditor: () => false,
      closeAnnotationEditor() {},
      closeActiveOverlay: () => false,
      closeNativeQuoteSelectionToolbar: () => false,
      hideAllTooltipsIfAny: () => false,
    },
  );
  assert.equal(closed, 1);
  assert.equal(stopped, 1);
});

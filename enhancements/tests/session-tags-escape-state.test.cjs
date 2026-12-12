const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { createNativeSessionNavigationEngine } = jiti('../../lib/native-session-navigation-engine.ts');

const navEng = createNativeSessionNavigationEngine();
const regSrc = fs.readFileSync(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');
assert.match(regSrc, /if \(ctx\.activeSessionTagsPopover\) \{ ctx\.fn\.closeSessionTagsPopover\(false\); return true; \}/);
assert.match(regSrc, /if \(ctx\.activeMenu\) \{ ctx\.fn\.closeMenu\(\); return true; \}/);

test('Escape closes the sidebar menu with session tag popover state owned by registry runtime', () => {
  const menu = {
    removed: false,
    querySelector() { return null; },
    remove() { this.removed = true; },
  };
  let activeMenu = menu;
  const eventCalls = [];
  navEng.handleGlobalEscapeKey(
    {
      key: 'Escape',
      preventDefault() { eventCalls.push('preventDefault'); },
      stopPropagation() { eventCalls.push('stopPropagation'); },
      stopImmediatePropagation() { eventCalls.push('stopImmediatePropagation'); },
    },
    {
      document: { querySelector: () => null, querySelectorAll: () => [] },
      isPluginEnabled: () => false,
      setSessionBatchMode() {},
      isBatchMode: () => false,
      getZoomDialog: () => null,
      closeComposerImageZoomModal() {},
      clearUsageDashboardModal: () => false,
      hasOpenAnnotationEditor: () => false,
      closeAnnotationEditor() {},
      closeActiveOverlay: () => {
        if (activeMenu) {
          activeMenu.remove();
          activeMenu = null;
          return true;
        }
        return false;
      },
      closeNativeQuoteSelectionToolbar: () => false,
      hideAllTooltipsIfAny: () => false,
    },
  );
  assert.equal(menu.removed, true);
  assert.deepEqual(eventCalls, ['preventDefault', 'stopPropagation', 'stopImmediatePropagation']);
});

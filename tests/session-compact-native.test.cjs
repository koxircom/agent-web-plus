const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { syncSessionItemCompact } = jiti(path.join(__dirname, '../lib/enhancement-preferences-store.ts'));

const source = fs.readFileSync('lib/enhancement-preferences-store.ts', 'utf8');
assert.match(source, /id === "session-item-compact"/);
assert.match(source, /syncSessionItemCompact/);

test('compact synchronizer keeps native rows untouched and retains legacy compatibility', () => {
  let enabled = true;
  const classes = new Set();
  const native = {
    hasAttribute: (key) => key === 'data-pi-native-session-menu-owner',
    querySelector() { throw Error('native row must not be scanned'); },
  };
  const doc = {
    documentElement: {
      classList: {
        add: (x) => classes.add(x),
        remove: (x) => classes.delete(x),
        toggle: (x, on) => (on ? classes.add(x) : classes.delete(x)),
      },
    },
    querySelectorAll: () => [native],
  };
  syncSessionItemCompact({ doc, isPluginEnabled: () => enabled, isSearchOpen: () => false });
  assert.equal(classes.has('pi-enh-session-compact-active'), true);
  enabled = false;
  syncSessionItemCompact({ doc, isPluginEnabled: () => enabled, isSearchOpen: () => false });
  assert.equal(classes.has('pi-enh-session-compact-active'), false);
});

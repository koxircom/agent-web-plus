const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { openComposerAddMenuWith } = jiti(path.join(__dirname, '../../lib/enhancements-runtime/composer-and-chat.ts'));

test('legacy menu bridge declines the native host but keeps legacy menus available', () => {
  let menuEl = null;
  let opened = 0;
  const bridge = (target) => openComposerAddMenuWith(target, {
    isPluginEnabled: () => true,
    getAddMenuEl: () => menuEl,
    setAddMenuEl: (el) => { opened++; menuEl = el; },
    closeComposerAddMenu: () => { menuEl = null; },
  });

  const native = { closest: selector => selector.includes('data-pi-native-composer-host') ? {} : null };
  assert.equal(bridge(native), false);
  assert.equal(opened, 0);

  const card = {};
  const legacy = { closest: selector => selector.includes('data-pi-native-composer-host="true"') ? null : selector.includes('pi-enh-cursor-composer') ? card : null };
  assert.equal(bridge(legacy), true);
  assert.equal(opened, 1);
});

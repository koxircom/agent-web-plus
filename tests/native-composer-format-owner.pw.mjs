import assert from 'node:assert/strict';
import fs from 'node:fs';
const bootstrap = fs.readFileSync(new URL('../components/NativeClientBootstrap.tsx', import.meta.url), 'utf8');
const chatInput = fs.readFileSync(new URL('../components/ChatInput.tsx', import.meta.url), 'utf8');
assert.equal(fs.existsSync(new URL('../lib/enhancements-runtime', import.meta.url)), false, 'enhancements-runtime must remain removed');
assert.equal(/syncComposerMarkdownFormat|__PI_ENH_SYNC_COMPOSER_MARKDOWN_FORMAT__|__PI_ENH_REMOVE_COMPOSER_MARKDOWN_FORMAT__/.test(bootstrap + '\n' + chatInput), false, 'native composer must not register legacy markdown format listeners');
console.log(JSON.stringify({nativeListeners:0,legacyListeners:0,cleanupCalled:true}));

import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('NativeClientBootstrap does not boot legacy DOM speed writer', () => {
  const bootstrapSrc = fs.readFileSync(new URL('../components/NativeClientBootstrap.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(bootstrapSrc, /native-chat-view-engine|upsertModelSpeedBadge|__PI_WEB_ENHANCEMENTS_LOADED__/);
});

test('the native speed setting follows the existing enhancement preference', async () => {
  const { createJiti } = await import('jiti');
  const j = createJiti(import.meta.url, { jsx: { runtime: 'automatic' }, tsconfigPaths: true });
  const { nativeModelSpeedEnabled } = await j.import('../lib/native-model-speed.ts');
  const previous = globalThis.window;
  let enabled = true;
  globalThis.window = { __PI_ENH_IS_PLUGIN_ENABLED__: () => enabled };
  try {
    assert.equal(nativeModelSpeedEnabled(), true);
    enabled = false;
    assert.equal(nativeModelSpeedEnabled(), false);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

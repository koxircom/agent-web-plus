import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertModelSpeedBadge } from '../lib/native-chat-view-engine.ts';

test('legacy speed writer leaves a native-owned speed host untouched', () => {
  let touched = false;
  const host = {
    getAttribute: (k) => (k === 'data-pi-native-model-speed-host' ? 'true' : null),
    querySelectorAll() { touched = true; throw Error('native host mutated'); },
  };
  upsertModelSpeedBadge({ querySelectorAll: () => [host] }, { tps: 12, output: 12 });
  assert.equal(touched, false);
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

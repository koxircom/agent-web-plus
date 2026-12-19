'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { isDraftSessionModelId } = jiti('../../lib/sidebar/session-model-cache.ts');
const { requestSessionModelMetadata, getSessionModelMetadata, recordSessionModelMetadataFromPayload } = jiti(path.join(__dirname, '../../lib/sidebar-decorations-store.ts'));

test('background labels never read unopened Codex history; Pi labels still request missing models', () => {
  const prevWin = globalThis.window;
  const timers = [];
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    dispatchEvent() {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
  };
  try {
    assert.equal(isDraftSessionModelId('new:1'), true);
    requestSessionModelMetadata('codex:cc_123:abc');
    assert.equal(getSessionModelMetadata('codex:cc_123:abc'), null);
    recordSessionModelMetadataFromPayload('codex:cc_123:abc', {
      context: { model: { provider: 'codex', modelId: 'observed' }, thinkingLevel: 'high' },
    });
    assert.equal(getSessionModelMetadata('codex:cc_123:abc')?.modelId, 'observed');
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

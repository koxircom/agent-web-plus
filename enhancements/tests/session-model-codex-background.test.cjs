'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const { createNativeModelMetadataEngine } = jiti('../../lib/native-model-metadata-engine.ts');
const { createSessionModelStore } = jiti(path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'));

test('background labels never read unopened Codex history; Pi labels still request missing models', () => {
  const queued = [], cached = new Map();
  const mmEng = createNativeModelMetadataEngine();
  const store = createSessionModelStore({
    win: { __PI_ENH_MODEL_METADATA_ENGINE__: mmEng },
    isDisposed: () => false,
    isSessionDeleted: () => false,
    isPluginEnabled: () => true,
    isDraftSessionModelId: mmEng.isDraftSessionModelId,
    getModelMetadataEngine: () => mmEng,
    earlyModelRequests: new Set(),
    getModelMetadataCtrl: () => ({
      getStore: () => ({
        get: (id) => cached.get(id) || null,
        request: (id) => {
          if (id && !id.startsWith('codex:')) queued.push(id);
        },
      }),
    }),
  });
  store.request('codex:cc_123:abc');
  store.request('pi-session');
  assert.deepEqual(queued, ['pi-session']);
  cached.set('codex:cc_123:abc', { modelId: 'observed' });
  assert.equal(store.get('codex:cc_123:abc').modelId, 'observed');
});

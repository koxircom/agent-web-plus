import test from 'node:test';
import assert from 'node:assert/strict';
import { insertDurationBadge, syncAllDurationBadges } from '../lib/native-chat-view-engine.ts';

test('legacy duration writer and scheduler leave a native-owned metrics host alone', () => {
  const host = {
    hasAttribute: (name) => name === 'data-pi-native-duration-owner',
    querySelector() { throw Error('native host queried'); },
    querySelectorAll() { throw Error('native host queried'); },
  };
  assert.doesNotThrow(() => insertDurationBadge({}, 10, 0, {}, 0, 0, null, 0, 0, 0, { findMessageMetricsHost: () => host }));
  assert.doesNotThrow(() => syncAllDurationBadges({
    findMessageMetricsHost: () => host,
    isPluginEnabled: () => true,
    isLiveRunning: () => false,
    findUserMessages: () => [],
    getMessageEntryId: () => null,
    knownTurnMetrics: new Map(),
    doc: { querySelector: () => null, querySelectorAll: () => [{}] },
  }));
});

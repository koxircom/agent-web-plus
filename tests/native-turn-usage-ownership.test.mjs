import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAllUsageBadges } from '../lib/native-chat-view-engine.ts';

test('legacy usage writer clears and yields to native hosts while retaining legacy pages', () => {
  let removed = 0, created = 0, hidden = 0;
  const stale = { remove() { removed++; } };
  let native = true;
  const host = {
    hasAttribute: (name) => native && name === 'data-pi-native-usage-owner',
    querySelector: () => (native ? stale : null),
    getAttribute: () => null,
    appendChild: () => created++,
  };
  const badge = { style: {}, setAttribute() {}, removeAttribute() {}, getAttribute() { return null; } };
  const deps = {
    findMessageMetricsHost: () => host,
    isPluginEnabled: () => true,
    knownTurnMetrics: new Map([['id', { turnUsage: { stepCount: 1, model: 'fixture' } }]]),
    getMessageEntryId: () => 'id',
    getUsageTooltip: () => ({ __currentBadge: stale }),
    hideUsageTooltip: () => hidden++,
    doc: { querySelectorAll: () => [{}], createElement: () => badge },
  };
  syncAllUsageBadges(deps);
  assert.equal(removed, 1);
  assert.equal(hidden, 1);
  assert.equal(created, 0);
  native = false;
  syncAllUsageBadges(deps);
  assert.equal(created, 1);
});

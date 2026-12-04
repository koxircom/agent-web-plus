'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { handleSearchSnippetKeydown } = jiti(
  path.join(__dirname, '../../lib/native-session-search-engine.ts')
);

function fixture(hovered) {
  const actions = [];
  const deps = {
    getActiveFocusedCard: () => hovered,
    navigateCardSnippets: (card, direction) => actions.push([card, direction]),
  };
  return {
    actions,
    run(target, key = 'ArrowDown') {
      const event = { target, key, preventDefault() { this.prevented = true; }, stopPropagation() {} };
      handleSearchSnippetKeydown(event, deps);
      return event;
    },
  };
}
const card = () => ({ querySelectorAll: () => [{}, {}] });
test('arrow keys navigate the focused result without mouse hover', () => {
  const result = card();
  const f = fixture(null);
  const target = { closest(selector) { return selector.includes('data-search-session-id') ? result : null; } };
  assert.equal(f.run(target).prevented, true);
  assert.deepEqual(f.actions, [[result, 1]]);
});
test('arrow keys also work when the result itself is focused', () => {
  const result = card();
  result.closest = (selector) => selector.includes('data-search-session-id') ? result : null;
  const f = fixture(null);
  assert.equal(f.run(result, 'ArrowUp').prevented, true);
  assert.deepEqual(f.actions, [[result, -1]]);
});
test('typing controls keep their arrow keys even while a result is hovered', () => {
  const f = fixture(card());
  const event = f.run({ closest: () => ({}) });
  assert.equal(event.prevented, undefined);
  assert.deepEqual(f.actions, []);
});
test('hover navigation still works outside editable controls', () => {
  const result = card();
  const f = fixture(result);
  assert.equal(f.run({ closest: () => null }, 'ArrowUp').prevented, true);
  assert.deepEqual(f.actions, [[result, -1]]);
});

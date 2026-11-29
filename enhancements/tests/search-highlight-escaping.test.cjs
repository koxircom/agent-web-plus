'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'), 'utf8');
const sessionSearch = fs.readFileSync(path.join(__dirname, '../../components/SessionSearch.tsx'), 'utf8');

function extractHelpers() {
  const start = source.indexOf('  function renderSearchHighlight(');
  const end = source.indexOf('\n  function highlightSearchResultsKeywords(', start);
  assert.ok(start >= 0 && end > start, 'renderSearchHighlight helper must exist in module 03');
  const context = {
    escapeHtml: (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  return context;
}

test('highlights literal ampersands without corrupting HTML entities', () => {
  const context = extractHelpers();
  assert.equal(context.renderSearchHighlight('A & B', /(&)/gi), 'A <mark class="pi-enh-search-highlight">&amp;</mark> B');
});

test('escapes matched and unmatched markup while preserving separate matches', () => {
  const context = extractHelpers();
  assert.equal(
    context.renderSearchHighlight('<tag> & <tag>', /(<tag>)/gi),
    '<mark class="pi-enh-search-highlight">&lt;tag&gt;</mark> &amp; <mark class="pi-enh-search-highlight">&lt;tag&gt;</mark>',
  );
});

test('unmatched text remains escaped', () => {
  const context = extractHelpers();
  assert.equal(context.renderSearchHighlight('<unsafe>', /(absent)/gi), '&lt;unsafe&gt;');
});

test('native SessionSearch renders escaped JSX highlights and module 03 skips native search cards', () => {
  assert.match(sessionSearch, /data-pi-native-search-result="true"/);
  assert.match(sessionSearch, /className=\{`pi-enh-search-highlight/);
  assert.match(source, /card\.hasAttribute\("data-pi-native-search-result"\)\) continue;/);
  const context = extractHelpers();
  if (typeof context.searchHighlightMatches === 'function') {
    let originalChanged = false;
    const element = {
      innerHTML: 'focused markup',
      querySelector: () => ({}),
      cloneNode: () => ({
        innerHTML: 'normal markup',
        querySelectorAll: () => [{ classList: { remove: (name) => assert.equal(name, 'is-focused-mark') } }],
      }),
      setAttribute: () => { originalChanged = true; },
    };
    assert.equal(context.searchHighlightMatches(element, 'normal markup'), true);
    assert.equal(context.searchHighlightMatches(element, 'different markup'), false);
    assert.equal(originalChanged, false);
  }
});

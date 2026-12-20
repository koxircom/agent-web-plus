'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createJiti } = require('jiti');

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { renderSearchHighlight, searchHighlightMatches } = jiti(
  path.join(__dirname, '../../lib/native-session-search-engine.ts')
);
const engineSource = fs.readFileSync(path.join(__dirname, '../../lib/native-session-search-engine.ts'), 'utf8');
const sessionSearch = fs.readFileSync(path.join(__dirname, '../../components/SessionSearch.tsx'), 'utf8');
const escapeHtml = (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

test('highlights literal ampersands without corrupting HTML entities', () => {
  assert.equal(renderSearchHighlight('A & B', /(&)/gi, escapeHtml), 'A <mark class="pi-enh-search-highlight">&amp;</mark> B');
});

test('escapes matched and unmatched markup while preserving separate matches', () => {
  assert.equal(
    renderSearchHighlight('<tag> & <tag>', /(<tag>)/gi, escapeHtml),
    '<mark class="pi-enh-search-highlight">&lt;tag&gt;</mark> &amp; <mark class="pi-enh-search-highlight">&lt;tag&gt;</mark>',
  );
});

test('unmatched text remains escaped', () => {
  assert.equal(renderSearchHighlight('<unsafe>', /(absent)/gi, escapeHtml), '&lt;unsafe&gt;');
});

test('native SessionSearch renders escaped JSX highlights and search engine skips native search cards', () => {
  assert.match(sessionSearch, /data-pi-native-search-result="true"/);
  assert.match(sessionSearch, /className=\{`pi-enh-search-highlight/);
  assert.match(engineSource, /card\.hasAttribute\("data-pi-native-search-result"\)\) continue;/);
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
  assert.equal(searchHighlightMatches(element, 'normal markup'), true);
  assert.equal(searchHighlightMatches(element, 'different markup'), false);
  assert.equal(originalChanged, false);
});

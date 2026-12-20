import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

// Exercise the actual legacy scanner, including its asynchronous fallback.
const source = fs.readFileSync(new URL('../enhancements/modules/06-chat-view-and-tool-cards.js', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('enhancements.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let scanner;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'syncLocalMarkdownImages') scanner = node.getText(parsed);
  ts.forEachChild(node, visit);
}
visit(parsed);
assert.ok(scanner, 'legacy scanner is present');

function image({native, src = ''}) {
  const attributes = new Map(src ? [['src', src]] : []);
  return {
    attributes, parentElement: null,
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    hasAttribute: name => attributes.has(name),
    closest: selector => selector === '[data-user-message-images="true"]' && native ? {} : null,
  };
}
function harness(img) {
  let reads = 0;
  const deps = {
    document: {querySelectorAll: () => [img]},
    getActiveSessionIdForFileApi: () => 'controlled-session',
    buildLocalFileApiUrl: () => null,
    fetchSessionMarkdownImages: async () => { reads++; return [{alt: '', apiUrl: '/api/files/unrelated.png'}]; },
  };
  const run = new Function('deps', `with(deps){${scanner};return syncLocalMarkdownImages;}`)(deps);
  return {run, reads: () => reads};
}

test('legacy fallback never replaces an unresolved native user attachment', async () => {
  const img = image({native: true});
  const h = harness(img);
  h.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.reads(), 0);
  assert.equal(img.getAttribute('src'), null);
  assert.equal(img.hasAttribute('data-pi-img-fetching'), false);
});

test('legacy images retain the existing recovery path', async () => {
  const img = image({native: false});
  const h = harness(img);
  h.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.reads(), 1);
  assert.equal(img.getAttribute('src'), '/api/files/unrelated.png');
});

test('a pending legacy lookup cannot overwrite an image now owned by a user message', async () => {
  const img = image({native: false});
  let release;
  const deps = {
    document: {querySelectorAll: () => [img]},
    getActiveSessionIdForFileApi: () => 'controlled-session',
    buildLocalFileApiUrl: () => null,
    fetchSessionMarkdownImages: () => new Promise(resolve => { release = resolve; }),
  };
  const run = new Function('deps', `with(deps){${scanner};return syncLocalMarkdownImages;}`)(deps);
  run();
  img.closest = selector => selector === '[data-user-message-images="true"]' ? {} : null;
  release([{apiUrl: '/api/files/unrelated.png'}]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(img.getAttribute('src'), null);
});

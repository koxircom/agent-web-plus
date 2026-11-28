'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { validateOptionalLoaderOwnership } = require('../build-pi-web-enhancements.cjs');

test('raw closure cannot replace the generated optional asset loader', () => {
  assert.doesNotThrow(() => validateOptionalLoaderOwnership('window.__PI_ENH_LOAD_OPTIONAL__("usage-panel")'));
  assert.throws(() => validateOptionalLoaderOwnership('root.__PI_ENH_LOAD_OPTIONAL__ = function () {}'), /可选组件加载器/);
  assert.doesNotThrow(() => validateOptionalLoaderOwnership(fs.readFileSync(path.join(root, 'enhancements/pi-web-enhancements.js'), 'utf8')));
});

test('published bundle has one loader and all generated optional assets match their integrity', () => {
  const bundle = fs.readFileSync(path.join(root, 'public/pi-web-enhancements.js'), 'utf8');
  assert.equal((bundle.match(/__PI_ENH_LOAD_OPTIONAL__\s*=\s*function\s*\(/g) || []).length, 1);
  const { manifest } = require('../build-optional-assets.cjs').buildOptionalAssets();
  assert.ok(bundle.includes(JSON.stringify(manifest)), 'the live loader uses the generated manifest');
  for (const name of ['usage-panel', 'xlsx-engine', 'image-editor']) {
    const asset = manifest[name];
    const bytes = fs.readFileSync(path.join(root, 'public', asset.path));
    assert.equal(asset.integrity, 'sha256-' + crypto.createHash('sha256').update(bytes).digest('base64'), name);
  }
});

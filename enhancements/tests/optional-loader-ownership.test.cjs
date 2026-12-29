'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { validateOptionalLoaderOwnership } = require('../build-agent-web-enhancements.cjs');

test('raw closure cannot replace the generated optional asset loader', () => {
  assert.doesNotThrow(() => validateOptionalLoaderOwnership('window.__PI_ENH_LOAD_OPTIONAL__("usage-panel")'));
  assert.throws(() => validateOptionalLoaderOwnership('root.__PI_ENH_LOAD_OPTIONAL__ = function () {}'), /可选组件加载器/);
  assert.doesNotThrow(() => validateOptionalLoaderOwnership(fs.readFileSync(path.join(root, 'enhancements/agent-web-enhancements.js'), 'utf8')));
});

test('native runtime owns optional asset loader and all generated optional assets match their integrity', () => {
  const bundle = fs.readFileSync(path.join(root, 'public/agent-web-enhancements.js'), 'utf8');
  assert.match(bundle, /Retired in v1\.22\.0/);
  const optionalLoaderTs = fs.readFileSync(path.join(root, 'lib/enhancements-runtime/optional-assets.ts'), 'utf8');
  assert.match(optionalLoaderTs, /export function installOptionalAssetsLoader/);
  assert.match(optionalLoaderTs, /win\[REGISTRY_KEY\] = loadOptional/);
  const generatedTs = fs.readFileSync(path.join(root, 'lib/optional-assets.generated.ts'), 'utf8');
  const { manifest } = require('../build-optional-assets.cjs').buildOptionalAssets();
  assert.ok(generatedTs.includes(JSON.stringify(manifest, null, 2)), 'generated TS manifest matches buildOptionalAssets()');
  for (const name of ['usage-panel', 'xlsx-engine', 'image-editor']) {
    const asset = manifest[name];
    const bytes = fs.readFileSync(path.join(root, 'public', asset.path));
    assert.equal(asset.integrity, 'sha256-' + crypto.createHash('sha256').update(bytes).digest('base64'), name);
  }
});

'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createJiti } = require('jiti');

const repoRoot = path.resolve(__dirname, '../..');
const manifestPath = path.join(repoRoot, 'enhancements/modules/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { installOptionalAssetsLoader } = jiti(path.join(repoRoot, 'lib/enhancements-runtime/optional-assets.ts'));

test('manifest declares retired native-ts runtime with zero legacy chunk files on disk', () => {
  assert.equal(manifest.retired, true);
  assert.equal(manifest.runtimeMode, 'native-ts');
  assert.equal(manifest.runtimeAsset, null);
  assert.deepEqual(manifest.chunks, {});
  assert.equal(manifest.totalLines, 8);

  const assetsDir = path.join(repoRoot, 'public/pi-web-assets');
  if (fs.existsSync(assetsDir)) {
    const legacy = fs.readdirSync(assetsDir).filter((n) => /^(enhancements|enh-chunk-.*)-[a-f0-9]{16}\.js$/.test(n));
    assert.deepEqual(legacy, []);
  }

  for (const name of ['xlsx-engine', 'usage-panel', 'image-editor']) {
    const entry = manifest.optionalAssets?.[name];
    assert.ok(entry?.path && entry?.integrity, `missing optional asset ${name}`);
    const abs = path.join(repoRoot, 'public', entry.path.slice(1));
    assert.equal(fs.existsSync(abs), true);
    const bytes = fs.readFileSync(abs);
    const digest = crypto.createHash('sha256').update(bytes).digest('base64');
    assert.equal(`sha256-${digest}`, entry.integrity);
  }
});

test('installOptionalAssetsLoader rejects tampered SHA-256 SRI entries before touching DOM and cleans up cleanly', async () => {
  const appended = [];
  const win = {
    document: {
      head: { appendChild: (el) => appended.push(el) },
      createElement: () => ({ remove() {} }),
    },
  };
  const cleanup = installOptionalAssetsLoader(win, {
    'usage-panel': { path: '/pi-web-assets/tampered.js', sha256: 'bad', integrity: 'md5-invalid' },
  });
  assert.equal(typeof win.__PI_ENH_LOAD_OPTIONAL__, 'function');
  await assert.rejects(() => win.__PI_ENH_LOAD_OPTIONAL__('usage-panel'), /完整性校验/);
  assert.equal(appended.length, 0);
  cleanup();
  assert.equal(win.__PI_ENH_LOAD_OPTIONAL__, undefined);
});

test('settings-bridge dynamically lazy-loads settings engines rather than eagerly importing at startup', () => {
  const sb = fs.readFileSync(path.join(repoRoot, 'lib/enhancements-runtime/settings-bridge.ts'), 'utf8');
  assert.doesNotMatch(sb, /^import\s+.*native-settings-(?:panels|ui)-engine/m);
  assert.match(sb, /import\("\.\.\/native-settings-panels-engine\.ts"\)/);
  assert.match(sb, /import\("\.\.\/native-settings-ui-engine\.ts"\)/);
});

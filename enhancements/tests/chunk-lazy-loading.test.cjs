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
const { loadXlsxEngine, isValidOptionalAssetIntegrity } = jiti(path.join(repoRoot, 'lib/optional-assets.ts'));

test('manifest declares retired native-ts runtime with zero legacy chunk or image-editor files on disk', () => {
  assert.equal(manifest.retired, true);
  assert.equal(manifest.runtimeMode, 'native-ts');
  assert.equal(manifest.runtimeAsset, undefined);
  assert.equal(manifest.chunks, undefined);
  assert.equal(manifest.modules, undefined);
  assert.equal(manifest.optionalAssets?.['image-editor'], undefined);
  assert.equal(manifest.optionalAssets?.['usage-panel'], undefined);

  const assetsDir = path.join(repoRoot, 'public/agent-web-assets');
  if (fs.existsSync(assetsDir)) {
    const legacy = fs.readdirSync(assetsDir).filter((n) => /^(enhancements|enh-chunk-.*|image-editor|usage-panel)-[a-f0-9]{16}\.js$/.test(n));
    assert.deepEqual(legacy, []);
  }

  const entry = manifest.optionalAssets?.['xlsx-engine'];
  assert.ok(entry?.path && entry?.integrity, 'missing optional asset xlsx-engine');
  const abs = path.join(repoRoot, 'public', entry.path.slice(1));
  assert.equal(fs.existsSync(abs), true);
  const bytes = fs.readFileSync(abs);
  const digest = crypto.createHash('sha256').update(bytes).digest('base64');
  assert.equal(`sha256-${digest}`, entry.integrity);
});

test('native optional asset loader rejects tampered SHA-256 SRI entries before touching DOM', async () => {
  const appended = [];
  const win = {
    document: {
      head: { appendChild: (el) => appended.push(el) },
      createElement: () => ({ remove() {} }),
    },
  };
  assert.equal(isValidOptionalAssetIntegrity({ path: '/agent-web-assets/tampered.js', sha256: 'bad', integrity: 'md5-invalid' }), false);
  await assert.rejects(
    () => loadXlsxEngine(win, {
      'xlsx-engine': { path: '/agent-web-assets/tampered.js', sha256: 'bad', integrity: 'md5-invalid' },
    }),
    /完整性校验/,
  );
  assert.equal(appended.length, 0);
});

test('AppShell dynamically lazy-loads SettingsPanel rather than eagerly importing at startup', () => {
  const panels = fs.readFileSync(path.join(repoRoot, 'components/app-shell/AppShellDynamicPanels.tsx'), 'utf8');
  assert.doesNotMatch(panels, /^import\s+.*SettingsPanel/m);
  assert.match(panels, /import\("\.\.\/SettingsPanel"\)/);
});

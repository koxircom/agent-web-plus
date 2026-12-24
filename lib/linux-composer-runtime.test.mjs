import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createJiti } from 'jiti';
const { linuxComposerFactory, preferLinuxComposerRuntime, AWP_LINUX_COMPOSER_PATH, MANAGED_LEGACY_DIGESTS } = await createJiti(import.meta.url).import('./linux-composer-runtime.ts');
const ext = (path, commands = [], resolvedPath) => ({ path, resolvedPath, commands: new Map(commands.map(name => [name, {}])) });
const root = '/fixture/agent';
const canonical = `${root}/extensions/composer-modes.ts`;
const trustedBytes = Buffer.from('known managed fixture');
const options = { readFile: () => trustedBytes, knownDigests: new Set([createHash('sha256').update(trustedBytes).digest('hex')]) };

test('factory is enabled only for Linux', () => {
  assert.equal(linuxComposerFactory('linux').length, 1);
  assert.deepEqual(linuxComposerFactory('win32'), []);
});
test('recognized installed extension is replaced only for this AWP loader', () => {
  const input = { extensions: [ext(AWP_LINUX_COMPOSER_PATH), ext(canonical, ['composer-goal']), ext('/other')], errors: [] };
  const result = preferLinuxComposerRuntime(input, root, 'linux', options);
  assert.deepEqual(result.extensions.map(e => e.path), [AWP_LINUX_COMPOSER_PATH, '/other']);
  assert.equal(input.extensions.length, 3);
});
test('custom, changed, missing and disabled extensions never get replaced or enabled', () => {
  const inline = ext(AWP_LINUX_COMPOSER_PATH);
  for (const extensions of [
    [inline],
    [inline, ext(canonical, ['composer-goal'])],
    [inline, ext(canonical, ['composer-goal']), ext('/custom', ['composer-mode'])],
  ]) {
    const bad = extensions.length === 2 ? { ...options, readFile: () => Buffer.from('modified') } : options;
    const result = preferLinuxComposerRuntime({ extensions, errors: [] }, root, 'linux', bad);
    assert.deepEqual(result.extensions, extensions.filter(e => e !== inline));
  }
  const unreadable = preferLinuxComposerRuntime({ extensions: [inline, ext(canonical)], errors: [] }, root, 'linux', { ...options, readFile: () => { throw Error('unreadable'); } });
  assert.deepEqual(unreadable.extensions.map(e => e.path), [canonical]);
});
test('non-Linux and missing inline factory remain exact no-ops', () => {
  const base = { extensions: [ext(canonical)], errors: [] };
  assert.equal(preferLinuxComposerRuntime(base, root, 'linux', options), base);
  assert.equal(preferLinuxComposerRuntime(base, root, 'win32', options), base);
});

test('earlier managed 30141/30142 copies are recognized and replaced by the bundled owner', () => {
  assert.equal(MANAGED_LEGACY_DIGESTS.has('67132c8cb16231237edeb276f25b7c2abe2a0a9d9d4f9ebb4e13f10de47a9bcd'), true);
  assert.equal(MANAGED_LEGACY_DIGESTS.has('15201d65b2f13538eb739948da5a3fab6fdd68822d289dbb980abb1acc35c628'), true);
});

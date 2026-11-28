import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const source = await readFile(path.join(root, 'enhancements/modules/06-chat-view-and-tool-cards.js'), 'utf8');
const ast = ts.createSourceFile('enhancement.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let legacy;
(function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'setupExclusiveMediaPlayback') legacy = node.getText(ast); ts.forEachChild(node, visit); })(ast);
assert.ok(legacy);
const bundle = await build({
  stdin: { resolveDir: root, loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom'; import { useExclusiveMediaPlayback } from './hooks/useExclusiveMediaPlayback';
    function Owner() { useExclusiveMediaPlayback(); return null; }
    const roots = new Map();
    window.mountOwner = (id) => { const host = document.createElement('div'); document.body.append(host); const root = createRoot(host); roots.set(id, {root,host}); flushSync(() => root.render(<Owner/>)); };
    window.unmountOwner = (id) => { const value = roots.get(id); if (value) { flushSync(() => value.root.unmount()); value.host.remove(); roots.delete(id); } };
  ` }, bundle: true, platform: 'browser', format: 'iife', write: false,
});
const pcm = Buffer.alloc(8000 * 12 * 2), header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(16000, 28);
header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
const wave = Buffer.concat([header, pcm]);
const server = createServer((req, res) => {
  if (req.url === '/tone.wav') { res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wave.length }); return res.end(wave); }
  if (req.url === '/bundle.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(bundle.outputFiles[0].contents); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><html><body>
    <audio id="a" src="/tone.wav"></audio><audio id="b" src="/tone.wav"></audio><video id="v" src="/tone.wav"></video>
    <script>
      let isDisposed = false; const activeCleanups = [];
      function addManagedListener(target,type,handler,options) { target.addEventListener(type,handler,options); activeCleanups.push(() => target.removeEventListener(type,handler,options)); }
      ${legacy}
      window.mountLegacy = () => { isDisposed = false; setupExclusiveMediaPlayback(); };
      window.unmountLegacy = () => { isDisposed = true; while (activeCleanups.length) activeCleanups.pop()(); };
      window.pauseCalls = {}; for (const media of document.querySelectorAll('audio,video')) { const pause=media.pause.bind(media); media.pause=() => { window.pauseCalls[media.id]=(window.pauseCalls[media.id]||0)+1; return pause(); }; }
    </script><script src="/bundle.js"></script></body></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  args: ['--no-sandbox', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
test.after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); });
async function fixture(t) {
  const page = await browser.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`); t.after(async () => { assert.deepEqual(errors, []); await page.close(); }); return page;
}
async function play(page, id) { await page.evaluate(id => document.getElementById(id).play(), id); }
async function paused(page, id) { return page.evaluate(id => document.getElementById(id).paused, id); }

test('native lifecycle keeps audio and video exclusive and survives multiple owners', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { mountOwner('first'); mountOwner('second'); });
  await page.waitForFunction(() => window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true);
  await play(page, 'a'); await play(page, 'v');
  assert.equal(await paused(page, 'a'), true); assert.equal(await paused(page, 'v'), false);
  assert.equal(await page.evaluate(() => window.pauseCalls.a), 1);
  await page.evaluate(() => unmountOwner('first')); await play(page, 'b');
  assert.equal(await paused(page, 'v'), true); assert.equal(await paused(page, 'b'), false);
  await page.evaluate(() => unmountOwner('second'));
  assert.equal(await page.evaluate(() => window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__), undefined);
  await play(page, 'a'); assert.equal(await paused(page, 'b'), false);
});

test('legacy compatibility yields to native owner and resumes after unmount without duplicate pauses', async t => {
  const page = await fixture(t);
  await page.evaluate(() => { mountLegacy(); mountOwner('native'); });
  await page.waitForFunction(() => window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true);
  await play(page, 'a'); await play(page, 'v');
  assert.equal(await paused(page, 'a'), true); assert.equal(await page.evaluate(() => window.pauseCalls.a), 1);
  await page.evaluate(() => unmountOwner('native')); await play(page, 'b');
  assert.equal(await paused(page, 'v'), true); assert.equal(await page.evaluate(() => window.pauseCalls.v), 1);
  await page.evaluate(() => unmountLegacy()); await play(page, 'a'); assert.equal(await paused(page, 'b'), false);
  await page.evaluate(() => mountLegacy()); await play(page, 'v'); assert.equal(await paused(page, 'a'), true);
});

test('already playing and dynamically inserted media obey the same document rule', async t => {
  const page = await fixture(t);
  await play(page, 'a'); await play(page, 'b');
  assert.equal(await paused(page, 'a'), false); assert.equal(await paused(page, 'b'), false);
  await page.evaluate(() => mountOwner('native')); await page.waitForFunction(() => window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true);
  await play(page, 'v'); assert.equal(await paused(page, 'a'), true); assert.equal(await paused(page, 'b'), true);
  await page.evaluate(() => { const node = document.createElement('audio'); node.id='dynamic'; node.src='/tone.wav'; document.body.append(node); });
  await play(page, 'dynamic'); assert.equal(await paused(page, 'v'), true);
  await page.evaluate(() => document.getElementById('dynamic').remove()); await play(page, 'a');
  assert.equal(await paused(page, 'a'), false);
});

// Isolated Chromium + IndexedDB. No product server or external traffic.
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({ stdin: { resolveDir: root, loader: 'ts', contents: `
  import * as store from './lib/prompt-submissions';
  import { reconcileObservedPromptSubmission as observe } from './lib/prompt-observer-reconciliation';
  window.fixture = { ...store, observe };
` }, alias: { '@': root }, bundle: true, write: false, format: 'iife' });
let unexpected = 0;
const server = http.createServer((req, res) => {
  if (req.method !== 'GET' || !['/', '/bundle.js'].includes(req.url)) { unexpected++; res.writeHead(404); return res.end(); }
  res.setHeader('content-type', req.url === '/' ? 'text/html' : 'text/javascript');
  res.end(req.url === '/' ? '<script src="/bundle.js"></script>' : bundle.outputFiles[0].text);
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin);
  const originals = Array.from({ length: 20 }, (_, i) => ({ sessionId: i === 1 ? 'B' : 'A', requestId: i < 2 ? 'same' : `id-${i}`, message: `original-${i}`, images: [{ data: i === 1 ? 'Qg==' : 'QQ==', mimeType: 'image/png' }], status: 'accepted', createdAt: i }));
  await page.evaluate(async rows => { for (const row of rows) await fixture.retainPromptSubmission(row); }, originals);
  await page.evaluate(() => {
    fixture.observe('same', { status: 'committed' }, 'A');
    fixture.observe('missing', { status: 'committed' }, 'B');
    fixture.observe('same', { status: 'unknown' }, 'B');
  });
  let rows = await page.evaluate(() => fixture.getPendingPromptSubmissions());
  assert.equal(rows.find(r => r.sessionId === 'A' && r.requestId === 'same').status, 'uncertain');
  assert.equal(rows.filter(f => f.sessionId === 'A' && f.requestId === 'same').length, 1);
  assert.equal(rows.find(r => r.sessionId === 'B' && r.requestId === 'same').message, 'original-1');
  assert.equal(await page.evaluate(() => fixture.getPendingPromptSubmissions().filter(fixture.needsPromptRecovery).length), 2);
  await page.evaluate(() => { fixture.observe('same', { status: 'accepted', inFlight: true }, 'A'); fixture.observe('same', { status: 'committed' }, 'A'); });
  assert.equal(await page.evaluate(() => fixture.getPendingPromptSubmissions().find(r => r.sessionId === 'A' && r.requestId === 'same').status), 'uncertain');
  await page.waitForFunction(() => new Promise(resolve => { const r = indexedDB.open('pi-web-prompt-submissions-v1'); r.onsuccess = () => { const db = r.result, q = db.transaction('submissions').objectStore('submissions').getAll(); q.onsuccess = () => { resolve(q.result.some(x => x.sessionId === 'A' && x.requestId === 'same' && x.terminalObserved === true)); db.close(); }; }; }));
  await page.reload();
  // A terminal observation during restore must apply only to its scoped identity.
  await page.evaluate(() => fixture.observe('id-2', { status: 'committed' }, 'A'));
  await page.evaluate(() => fixture.waitForPromptSubmissionRestore());
  rows = await page.evaluate(() => fixture.getPendingPromptSubmissions());
  assert.equal(rows.length, 20);
  for (const original of originals) { const current = rows.find(r => r.sessionId === original.sessionId && r.requestId === original.requestId); assert.equal(current.message, original.message); assert.deepEqual(current.images, original.images); }
  assert.equal(rows.find(r => r.requestId === 'id-2').status, 'uncertain');
  assert.equal(rows.find(r => r.requestId === 'same' && r.sessionId === 'A').status, 'uncertain');
  // A second current-version page sharing this tab identity has an older
  // in-memory accepted snapshot. Its later status write must not erase the
  // marker or replace the first page's exact stored original.
  const tab = await page.evaluate(() => sessionStorage.getItem('pi-web:prompt-submissions-tab-v1'));
  const second = await context.newPage();
  await second.goto(origin);
  await second.evaluate(id => sessionStorage.setItem('pi-web:prompt-submissions-tab-v1', id), tab);
  await second.reload();
  await second.evaluate(() => fixture.waitForPromptSubmissionRestore());
  await page.evaluate(() => fixture.observe('id-3', { status: 'committed' }, 'A'));
  await page.waitForFunction(() => new Promise(resolve => { const r = indexedDB.open('pi-web-prompt-submissions-v1'); r.onsuccess = () => { const db=r.result,q=db.transaction('submissions').objectStore('submissions').getAll(); q.onsuccess=()=>{resolve(q.result.some(x=>x.requestId==='id-3'&&x.terminalObserved));db.close()}; }; }));
  await second.evaluate(() => { fixture.observe('id-3', { status: 'unknown' }, 'A'); fixture.observe('id-3', { status: 'accepted', inFlight: true }, 'A'); });
  // Enqueue behind the status writes, so their IDB transactions have completed.
  await second.evaluate(async () => { try { await fixture.retainPromptSubmission({ sessionId:'A', requestId:'no-capacity', message:'x', status:'sending', createdAt:30 }); } catch {} });
  await second.reload();
  await second.evaluate(() => fixture.waitForPromptSubmissionRestore());
  const afterConcurrent = await second.evaluate(() => fixture.getPendingPromptSubmissions().find(r => r.requestId === 'id-3'));
  assert.equal(afterConcurrent.status, 'uncertain');
  assert.equal(afterConcurrent.terminalObserved, true);
  assert.equal(afterConcurrent.message, 'original-3');
  assert.deepEqual(afterConcurrent.images, originals[3].images);
  // If the on-disk original changed, a stale observer's write must not replace
  // the changed text or attachment. The rejected update is safe after reload.
  await page.evaluate(() => new Promise((resolve, reject) => { const r=indexedDB.open('pi-web-prompt-submissions-v1'); r.onsuccess=()=>{const db=r.result,t=db.transaction('submissions','readwrite'),s=t.objectStore('submissions'),q=s.getAll();q.onsuccess=()=>{const row=q.result.find(x=>x.requestId==='id-4');s.put({...row,message:'newer-original',images:[{data:'Qg==',mimeType:'image/png'}]})};t.oncomplete=()=>{db.close();resolve()};t.onabort=()=>reject(t.error)};r.onerror=()=>reject(r.error) }));
  await page.evaluate(() => fixture.observe('id-4', { status: 'committed' }, 'A'));
  await page.evaluate(async () => { try { await fixture.retainPromptSubmission({ sessionId:'A', requestId:'no-capacity-2', message:'x', status:'sending', createdAt:31 }); } catch {} });
  await page.reload(); await page.evaluate(() => fixture.waitForPromptSubmissionRestore());
  const changed = await page.evaluate(() => fixture.getPendingPromptSubmissions().find(r => r.requestId === 'id-4'));
  assert.equal(changed.message, 'newer-original');
  assert.equal(changed.images[0].data, 'Qg==');
  const blocked = await page.evaluate(async () => { try { await fixture.retainPromptSubmission({ sessionId: 'A', requestId: 'new', message: 'new', status: 'sending', createdAt: 21 }); return false; } catch { return true; } });
  assert.equal(blocked, true, 'observation cannot release an unproven original');
  assert.equal(unexpected, 0);
  console.log('PASS: terminal visibility, scoped reload, replay, concurrent status and changed-original preservation; no unsafe capacity release');
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }

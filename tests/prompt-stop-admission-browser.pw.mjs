// Real Chromium IndexedDB and real client, with a loopback-only synthetic server.
import http from 'node:http';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { build } = require('esbuild'), { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const hook = readFileSync(root + '/hooks/useAgentSession.ts', 'utf8');
const sendSource = readFileSync(root + '/hooks/use-agent-session/runSessionSend.ts', 'utf8');
const sendActionSource = sendSource.slice(sendSource.indexOf('export async function runSessionSendAction')).replace('export async function runSessionSendAction', 'async function runSessionSendAction');
const preparation = readFileSync(root + '/lib/prompt-preparation.ts', 'utf8').replace('export function', 'function');
const extract = (a, b) => hook.slice(hook.indexOf(a), hook.indexOf(b, hook.indexOf(a)));
const code = stripTypeScriptTypes(preparation + '\n' + sendActionSource + '\n' + extract('  const handleSend = useCallback', '  const executeBash = useCallback') + '\n' + extract('  const executeBash = useCallback', '  const handleFork = useCallback')) + '\nreturn {handleSend,handleAbort};';
const testSource = readFileSync(root + '/hooks/prompt-stop-draft.test.mjs', 'utf8');
let harness = testSource.slice(testSource.indexOf('function harness('), testSource.indexOf("for (const engine of ['pi', 'codex']) test("));
harness = harness.replace('crypto: webcrypto', 'crypto: window.crypto').replace('vm.runInNewContext(code, scope)', "Function('scope', 'with(scope){' + code + '}')(scope)");
const bundle = await build({ stdin: { resolveDir: root, loader: 'ts', contents: `
  import * as client from './lib/agent-client';
  import * as outbox from './lib/prompt-submissions';
  import * as draft from './lib/draft-store';
  import * as draftTransaction from './lib/draft-recovery-transaction';
  import { pendingSessionInfo } from './lib/session-catalog-client';
  const draftStore = draft;
  const code = ${JSON.stringify(code)};
  ${harness}
  window.fixture = { harness, outbox, draft, draftTransaction };
` }, alias: { '@': root }, bundle: true, write: false, format: 'iife' });
const server = http.createServer((req, res) => {
  if (req.method !== 'GET' || !['/', '/bundle.js'].includes(req.url)) { res.writeHead(404); res.end(); return; }
  res.setHeader('content-type', req.url === '/' ? 'text/html' : 'text/javascript');
  res.end(req.url === '/' ? '<!doctype html><script src="/bundle.js"></script>' : bundle.outputFiles[0].text);
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  const results = [];
  for (const engine of ['pi', 'codex']) {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request(), url = request.url();
      if (!url.startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') { posts.push(JSON.parse(request.postData()).type); return route.fulfill({ json: { success: true, receipt: { status: 'accepted' } } }); }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(() => fixture.outbox.waitForPromptSubmissionRestore());
    // Hold the native outbox store's writer transaction so retention is pending.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('pi-web-prompt-submissions-v1');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('submissions', 'readwrite'), store = tx.objectStore('submissions');
        let hold = true, ready = false;
        window.releaseOutbox = () => { hold = false; };
        tx.oncomplete = () => db.close();
        tx.onerror = () => reject(tx.error);
        const keepAlive = () => { if (!hold) return; const r = store.get('synthetic-lock'); r.onsuccess = () => { if (!ready) { ready = true; resolve(); } keepAlive(); }; r.onerror = () => reject(r.error); };
        keepAlive();
      };
    }));
    await page.evaluate(engine => {
      window.h = fixture.harness(engine, async () => true, false);
      window.sending = h.handleSend('synthetic existing', [{ data: 'AQID', mimeType: 'image/png' }], { text: 'synthetic existing', files: [{ id: 'synthetic-file', name: 'file.txt', size: 4, type: 'text/plain', status: 'uploaded', serverRelativePath: 'uploads/synthetic-file' }] });
    }, engine);
    await page.waitForFunction(() => h.scope.preparationRef.current !== null);
    await page.evaluate(async () => { await h.handleAbort(); window.releaseOutbox(); await window.sending; });
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
    const saved = await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions().map(row => ({ message: row.message, image: row.images?.[0]?.data, attachment: row.composerRecovery?.files?.[0]?.serverRelativePath, status: row.status })));
    assert.deepEqual(saved, [{ message: 'synthetic existing', image: 'AQID', attachment: 'uploads/synthetic-file', status: 'uncertain' }]);
    await page.reload();
    await page.evaluate(() => fixture.outbox.waitForPromptSubmissionRestore());
    const reloaded = await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions().map(row => ({ message: row.message, image: row.images?.[0]?.data, attachment: row.composerRecovery?.files?.[0]?.serverRelativePath, status: row.status })));
    assert.deepEqual(reloaded, saved);
    results.push({ engine, blockedOutbox: true, promptPosts: 0, retainedAfterReload: true });
    await context.close();
  }
  {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request();
      if (!request.url().startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') { posts.push(JSON.parse(request.postData()).type); return route.fulfill({ json: { success: true } }); }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(() => { window.entered = false; window.move = new Promise(resolve => { window.releaseMove = resolve; }); window.h = fixture.harness('pi', async () => { window.entered = true; return window.move; }); window.sending = h.handleSend('synthetic write blocked'); });
    await page.waitForFunction(() => window.entered && fixture.outbox.getPendingPromptSubmissions().length === 1);
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('pi-web-prompt-submissions-v1');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('submissions', 'readwrite'), store = tx.objectStore('submissions');
        let hold = true, ready = false; window.releaseStatusLock = () => { hold = false; };
        tx.oncomplete = () => db.close(); tx.onerror = () => reject(tx.error);
        const keepAlive = () => { if (!hold) return; const r = store.get('synthetic-lock'); r.onsuccess = () => { if (!ready) { ready = true; resolve(); } keepAlive(); }; r.onerror = () => reject(r.error); }; keepAlive();
      };
    }));
    const started = Date.now();
    await page.evaluate(async () => { await h.handleAbort(); window.releaseMove(true); await window.sending; });
    assert(Date.now() - started < 5000, 'a stalled status write must not hang Stop');
    assert(await page.evaluate(() => h.state.notices.some(n => n.message.includes('原文状态尚未确认'))));
    assert.equal(await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions()[0].message), 'synthetic write blocked');
    assert.deepEqual(posts, []); assert.deepEqual(errors, []);
    await page.evaluate(() => window.releaseStatusLock());
    results.push({ blockedStatusWrite: true, boundedStop: true, originalRetained: true, promptPosts: 0 });
    await context.close();
  }
  for (const engine of ['pi', 'codex']) {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request();
      if (!request.url().startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') { posts.push(JSON.parse(request.postData()).type); return route.fulfill({ json: { success: true, receipt: { status: 'accepted' } } }); }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => { await fixture.outbox.waitForPromptSubmissionRestore(); await fixture.draftTransaction.readDraftRecord('new:synthetic'); });
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('pi-web-draft-recovery-v1', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
        let hold = true, ready = false;
        window.releaseDraft = () => { hold = false; };
        tx.oncomplete = () => db.close(); tx.onerror = () => reject(tx.error);
        const keepAlive = () => { if (!hold) return; const r = store.get('synthetic-lock'); r.onsuccess = () => { if (!ready) { ready = true; resolve(); } keepAlive(); }; r.onerror = () => reject(r.error); };
        keepAlive();
      };
    }));
    await page.evaluate(engine => {
      window.moveEntered = false;
      window.h = fixture.harness(engine, async (previous, next) => { window.moveEntered = true; return Boolean(await fixture.draft.migrateIdentifiedDraft(previous, next)); });
      window.sending = h.handleSend('synthetic new', [{ data: 'AQID', mimeType: 'image/png' }]);
    }, engine);
    await page.waitForFunction(() => window.moveEntered && fixture.outbox.getPendingPromptSubmissions().length === 1);
    await page.evaluate(async () => { await h.handleAbort(); window.releaseDraft(); await window.sending; });
    assert.deepEqual(posts, []); assert.deepEqual(errors, []);
    const saved = await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions().map(row => ({ message: row.message, image: row.images?.[0]?.data, status: row.status })));
    assert.deepEqual(saved, [{ message: 'synthetic new', image: 'AQID', status: 'uncertain' }]);
    await page.reload(); await page.evaluate(() => fixture.outbox.waitForPromptSubmissionRestore());
    const reloaded = await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions().map(row => ({ message: row.message, image: row.images?.[0]?.data, status: row.status })));
    assert.deepEqual(reloaded, saved);
    results.push({ engine, blockedDraftMove: true, promptPosts: 0, retainedAfterReload: true });
    await context.close();
  }
  for (const engine of ['pi', 'codex']) {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], errors = [];
    await context.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) { if (key === 'pi-web:unconfirmed-prompts-v1') throw Error('synthetic storage failure'); return set.call(this, key, value); };
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request();
      if (!request.url().startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData()); posts.push(body.type);
        if (body.type === 'stage_prompt') return route.fulfill({ json: { success: true, requestId: body.requestId, receipt: { status: 'staged' } } });
        return route.fulfill({ json: { success: true } });
      }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(engine => {
      window.h = fixture.harness(engine, async () => true, false);
      h.scope.bindUserMessageIdentity = () => queueMicrotask(() => { void h.handleAbort(); });
      window.sending = h.handleSend('synthetic staged', [{ data: 'AQID', mimeType: 'image/png' }], { text: 'synthetic staged', files: [{ id: 'synthetic-file', name: 'file.txt', size: 4, type: 'text/plain', status: 'uploaded', serverRelativePath: 'uploads/synthetic-file' }] });
    }, engine);
    await page.evaluate(() => window.sending);
    assert.deepEqual(posts, ['stage_prompt']); assert.deepEqual(errors, []);
    const staged = await page.evaluate(() => fixture.outbox.getPendingPromptSubmissions().map(row => ({ message: row.message, image: row.images?.[0]?.data, status: row.status })));
    assert.deepEqual(staged, [{ message: 'synthetic staged', image: 'AQID', status: 'staged' }]);
    assert(await page.evaluate(() => h.state.notices.some(n => n.message.includes('附件卡片仅在当前页面'))));
    results.push({ engine, stagedBackup: true, promptPosts: 0, stagedStatePreserved: true });
    await context.close();
  }
  for (const isNew of [false, true]) {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], errors = [];
    await context.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) { if (key === 'pi-web:unconfirmed-prompts-v1') throw Error('synthetic storage failure'); return set.call(this, key, value); };
    });
    page.on('pageerror', error => errors.push(error.message));
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      const request = route.request();
      if (!request.url().startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData()); posts.push(body.type);
        if (body.type === 'stage_prompt') { if (posts.length === 1) { enter(); await gate; } return route.fulfill({ status: 503, json: { error: 'synthetic unavailable' } }); }
        return route.fulfill({ json: { success: true } });
      }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(isNew => {
      window.h = fixture.harness('pi', async () => true, isNew);
      window.sending = h.handleSend('synthetic failure', [{ data: 'AQID', mimeType: 'image/png' }], { text: 'synthetic failure', files: [{ id: 'synthetic-file', name: 'file.txt', size: 4, type: 'text/plain', status: 'uploaded', serverRelativePath: 'uploads/synthetic-file' }] });
    }, isNew);
    await entered;
    await page.evaluate(() => h.handleAbort()); release();
    await page.evaluate(() => window.sending);
    assert.deepEqual(posts, ['stage_prompt', 'stage_prompt']); assert.deepEqual(errors, []);
    const state = await page.evaluate(() => ({ restored: h.state.restored, notices: h.state.notices.map(n => n.message), rows: fixture.outbox.getPendingPromptSubmissions().length }));
    assert.equal(state.rows, 0); assert.equal(state.restored.length, 1);
    assert.equal(state.restored[0][0], 'synthetic failure'); assert.equal(state.restored[0][1][0].data, 'AQID');
    assert.equal(state.restored[0][3][0].serverRelativePath, 'uploads/synthetic-file');
    assert(state.notices.some(message => message.includes('退回输入框') && message.includes('备份未确认')));
    results.push({ isNew, failedBackups: true, promptPosts: 0, contentRestored: true });
    await context.close();
  }
  for (const priorStatus of ['pending', 'accepted', 'handoff', 'rejected']) for (const stopped of [false, true]) {
    const context = await browser.newContext(), page = await context.newPage(), posts = [], paths = [], errors = [];
    await context.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) { if (key === 'pi-web:unconfirmed-prompts-v1') throw Error('synthetic storage failure'); return set.call(this, key, value); };
    });
    page.on('pageerror', error => errors.push(error.message));
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      const request = route.request();
      if (!request.url().startsWith(origin + '/')) return route.abort();
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData()); posts.push(body.type); paths.push(new URL(request.url()).pathname);
        if (body.type === 'stage_prompt') { enter(); await gate; return route.fulfill({ json: { success: true, requestId: body.requestId, receipt: { status: priorStatus, inFlight: true } } }); }
        return route.fulfill({ json: { success: true } });
      }
      return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(() => { window.h = fixture.harness('pi', async () => true, false); window.sending = h.handleSend('synthetic prior', [{ data: 'AQID', mimeType: 'image/png' }]); });
    await entered;
    if (stopped) await page.evaluate(() => h.handleAbort());
    release(); await page.evaluate(() => window.sending);
    if (stopped) await page.waitForFunction(() => !h.scope.stopInFlightRef.current);
    const stopSent = stopped && ['pending', 'accepted'].includes(priorStatus);
    assert.deepEqual(posts, stopSent ? ['stage_prompt', 'abort'] : ['stage_prompt']);
    assert(paths.every(path => path === '/api/agent/synthetic-pi'));
    assert.deepEqual(errors, []);
    const state = await page.evaluate(() => ({ rows: fixture.outbox.getPendingPromptSubmissions(), restored: h.state.restored, notices: h.state.notices.map(n => n.message) }));
    assert.equal(state.rows.length, priorStatus === 'handoff' ? 0 : 1, `prior=${priorStatus} stopped=${stopped} notices=${JSON.stringify(state.notices)}`);
    if (state.rows.length) { assert.equal(state.rows[0].message, 'synthetic prior'); assert.equal(state.rows[0].images[0].data, 'AQID'); }
    assert.equal(state.restored.length, 0);
    if (!['accepted', 'handoff'].includes(priorStatus)) { assert.equal(state.rows[0].status, 'uncertain'); assert(state.notices.some(message => message.includes('待确认'))); }
    results.push({ priorStatus, stopped, promptPosts: 0, localOriginalRetained: state.rows.length === 1, stopSentAfterPriorAdmission: stopSent });
    await context.close();
  }
  console.log(JSON.stringify({ status: 'passed', scope: 'isolated Chromium IndexedDB', results }));
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }

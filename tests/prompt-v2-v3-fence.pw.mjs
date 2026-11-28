// Real Chromium compatibility fence for the v2 -> v3 prompt outbox upgrade.
// All page traffic is served by this local fixture; no real prompt endpoint is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
assert.ok(executablePath && fs.existsSync(executablePath), 'PLAYWRIGHT_CHROMIUM_EXECUTABLE must point to the approved local Chromium binary');

const bundle = await esbuild.build({
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { I18nProvider } from './hooks/useI18n';
      import { ChatInput } from './components/ChatInput';
      import { isPromptRejectedError, sendAgentCommand } from './lib/agent-client';
      import * as promptStore from './lib/prompt-submissions';

      function Fixture() {
        const composer = React.useRef(null);
        const [lastResult, setLastResult] = React.useState(null);
        const rows = React.useSyncExternalStore(
          promptStore.subscribePendingPromptSubmissions,
          promptStore.getPendingPromptSubmissions,
          promptStore.getServerPendingPromptSubmissions,
        );
        const onSend = React.useCallback(async (message, images) => {
          try {
            await sendAgentCommand('synthetic-session', {
              type: 'prompt',
              message,
              ...(images?.length ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) } : {}),
            });
            setLastResult({ kind: 'sent' });
          } catch (error) {
            const rejected = isPromptRejectedError(error);
            setLastResult({ kind: 'error', code: error?.code ?? null, accepted: error?.accepted ?? null, message: error?.message ?? String(error), rejected });
            if (rejected) {
              composer.current?.restoreSubmission(
                message,
                images?.map(({ data, mimeType }) => ({ data, mimeType })),
                'synthetic-composer',
              );
            }
          }
        }, []);

        window.fixture = {
          waitForRestore: () => promptStore.waitForPromptSubmissionRestore(),
          rows: () => promptStore.getPendingPromptSubmissions(),
          result: () => lastResult,
          readDatabase: () => new Promise((resolve, reject) => {
            const request = indexedDB.open('pi-web-prompt-submissions-v1');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const tx = db.transaction('submissions', 'readonly');
              const getAll = tx.objectStore('submissions').getAll();
              getAll.onerror = () => reject(getAll.error);
              getAll.onsuccess = () => resolve({ version: db.version, rows: getAll.result });
              tx.oncomplete = () => db.close();
            };
          }),
        };

        return <I18nProvider><ChatInput ref={composer} draftKey="synthetic-composer" currentPromptSessionId="synthetic-session"
          onSend={onSend} onAbort={() => {}} isStreaming={false} /></I18nProvider>;
      }
      createRoot(document.getElementById('root')).render(<Fixture />);
    `,
  },
  bundle: true,
  write: false,
  loader: { '.css': 'empty' },
  format: 'iife',
  alias: { '@': root },
  define: { 'process.env.NODE_ENV': '"production"' },
});

const DB_NAME = 'pi-web-prompt-submissions-v1';
const TAB_KEY = 'pi-web:prompt-submissions-tab-v1';
const LEGACY_KEY = 'pi-web:unconfirmed-prompts-v1';
const targetTabId = 'synthetic-v2-tab-owner';
const legacyRow = {
  requestId: 'synthetic-v2-request',
  sessionId: 'synthetic-v2-session',
  message: 'v2 original text must survive the v3 upgrade',
  images: [{ data: 'c3ludGhldGljLWltYWdl', mimeType: 'image/png' }],
  status: 'uncertain',
  createdAt: 1732600000000,
  deliveryProtocol: 2,
};
const namespacedKey = JSON.stringify([targetTabId, legacyRow.sessionId, legacyRow.requestId]);
const v2Record = { ...legacyRow, key: namespacedKey, tabId: targetTabId };
const unknownRecord = { key: 'synthetic-unknown-row', tabId: 'future-owner', futureSchema: { revision: 17, payload: ['preserve', 3] } };

const requestCounts = { stage_prompt: 0, prompt: 0, otherPost: 0 };
const postedCommands = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/bundle.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
    res.end(bundle.outputFiles[0].text);
    return;
  }
  if (req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { body = null; }
    if (req.url?.startsWith('/api/agent/')) {
      if (body?.type === 'stage_prompt') requestCounts.stage_prompt++;
      else if (body?.type === 'prompt') requestCounts.prompt++;
      else requestCounts.otherPost++;
      postedCommands.push({ url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: {}, receipt: { status: 'accepted' } }));
      return;
    }
  }
  if (req.url?.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
    return;
  }
  if (req.url === '/legacy') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body>synthetic legacy v2 holder</body></html>');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});

let browser;
let context;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1120, height: 820 } });

  const oldPage = await context.newPage();
  const pageErrors = [];
  oldPage.on('pageerror', (error) => pageErrors.push(`legacy: ${error.message}`));
  await oldPage.goto(`${url}/legacy`);
  const legacySetup = await oldPage.evaluate(({ dbName, record, unknown }) => new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.createObjectStore('submissions', { keyPath: 'key' });
      store.createIndex('tabId', 'tabId', { unique: false });
      store.put(record);
      store.put(unknown);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = (event) => {
        window.versionChange = { oldVersion: event.oldVersion, newVersion: event.newVersion };
      };
      window.legacyDb = db;
      resolve({ version: db.version, open: db.objectStoreNames.contains('submissions') });
    };
  }), { dbName: DB_NAME, record: v2Record, unknown: unknownRecord });
  assert.deepEqual(legacySetup, { version: 2, open: true }, 'fixture must hold a real v2 connection open');

  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`new: ${error.message}`));
  await page.addInitScript(({ tabKey, tabId, legacyKey, row }) => {
    sessionStorage.setItem(tabKey, tabId);
    sessionStorage.setItem(legacyKey, JSON.stringify([row]));
  }, { tabKey: TAB_KEY, tabId: targetTabId, legacyKey: LEGACY_KEY, row: legacyRow });
  await page.goto(url);
  await page.waitForFunction(() => window.fixture !== undefined);
  await page.evaluate(() => fixture.waitForRestore());
  await oldPage.waitForFunction(() => window.versionChange?.newVersion === 3);

  const composer = page.locator('textarea.chat-input-textarea');
  const originalInput = 'synthetic prompt must stay in the composer while v2 is open';
  await composer.fill(originalInput);
  await page.getByRole('button', { name: '发送' }).click();
  await page.waitForFunction(() => fixture.result()?.kind === 'error');
  await page.waitForFunction((value) => document.querySelector('textarea.chat-input-textarea')?.value === value, originalInput);
  const blockedResult = await page.evaluate(() => fixture.result());
  assert.equal(blockedResult.code, 'prompt_rejected', 'database block is a definite no-send rejection');
  assert.equal(blockedResult.accepted, false);
  assert.equal(blockedResult.rejected, true);
  assert.match(blockedResult.message, /消息库暂不可用|退回输入框/);
  assert.equal(requestCounts.stage_prompt, 0, 'blocked v2 connection must not use server staging fallback');
  assert.equal(requestCounts.prompt, 0, 'blocked v2 connection must not POST a prompt');
  assert.equal(requestCounts.otherPost, 0, 'no other agent POST is allowed during blocked admission');
  const blockedEvidence = {
    result: blockedResult,
    composerRetained: await composer.inputValue(),
    posts: { ...requestCounts },
  };
  // The new page's open(v3) request is queued behind the old connection, so
  // another open() from that origin would queue behind it too. Read through
  // the already-open v2 connection while the upgrade is blocked.
  const beforeUpgrade = await oldPage.evaluate(() => new Promise((resolve, reject) => {
    const db = window.legacyDb;
    let rows;
    try {
      const tx = db.transaction('submissions', 'readonly');
      const request = tx.objectStore('submissions').getAll();
      request.onsuccess = () => { rows = request.result; };
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => resolve({ version: db.version, rows });
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('v2 readback transaction failed'));
    } catch (error) { reject(error); }
  }));
  assert.equal(beforeUpgrade.version, 2, 'a blocked upgrade must not partially bump the database version');
  assert.deepEqual(beforeUpgrade.rows.find((row) => row.key === namespacedKey), v2Record, 'existing v2 namespaced original remains unchanged while blocked');
  assert.deepEqual(beforeUpgrade.rows.find((row) => row.key === unknownRecord.key), unknownRecord, 'unknown v2 row remains untouched while blocked');

  await oldPage.evaluate(() => window.legacyDb.close());
  await page.getByRole('button', { name: '发送' }).click();
  await page.waitForFunction(() => fixture.result()?.kind === 'sent');
  await page.waitForFunction(() => fixture.readDatabase().then(({ version }) => version === 3));
  assert.equal(await composer.inputValue(), '', 'successful retry clears the composer');
  assert.equal(requestCounts.stage_prompt, 0, 'no staging fallback is used after retry');
  assert.equal(requestCounts.prompt, 1, 'successful retry sends exactly one prompt');
  assert.equal(requestCounts.otherPost, 0);
  assert.equal(postedCommands.filter((entry) => entry.body?.type === 'prompt').length, 1);
  assert.equal(postedCommands.find((entry) => entry.body?.type === 'prompt').body.message, originalInput);

  const afterUpgrade = await page.evaluate(() => fixture.readDatabase());
  assert.equal(afterUpgrade.version, 3);
  assert.deepEqual(afterUpgrade.rows.find((row) => row.key === namespacedKey), v2Record, 'existing v2 namespaced text, image and status survive upgrade');
  assert.deepEqual(afterUpgrade.rows.find((row) => row.key === unknownRecord.key), unknownRecord, 'unknown database rows survive upgrade unchanged');
  assert.ok(await page.evaluate((requestId) => fixture.rows().some((row) => row.requestId === requestId), legacyRow.requestId), 'the v2 namespace remains visible to its owner after restore');

  const legacyReopen = await oldPage.evaluate((dbName) => new Promise((resolve) => {
    let request;
    try { request = indexedDB.open(dbName, 2); }
    catch (error) { resolve({ name: error?.name ?? 'unknown' }); return; }
    request.onsuccess = () => {
      const version = request.result.version;
      request.result.close();
      resolve({ name: 'success', version });
    };
    request.onerror = () => resolve({ name: request.error?.name ?? 'unknown' });
  }), DB_NAME);
  assert.deepEqual(legacyReopen, { name: 'VersionError' }, 'a v2 client cannot reopen or write a database after v3 succeeds');
  const finalReadback = await page.evaluate(() => fixture.readDatabase());
  assert.equal(finalReadback.version, 3, 'the rejected v2 reopen leaves the upgraded database at v3');
  assert.deepEqual(finalReadback.rows.find((row) => row.key === namespacedKey), v2Record);
  assert.deepEqual(finalReadback.rows.find((row) => row.key === unknownRecord.key), unknownRecord);
  assert.deepEqual(pageErrors, [], 'browser execution has no uncaught page errors');

  console.log(JSON.stringify({
    status: 'passed',
    browser: executablePath,
    blockedAttempt: blockedEvidence,
    successfulRetry: { version: afterUpgrade.version, promptPosts: requestCounts.prompt, stagePosts: requestCounts.stage_prompt },
    legacyReopen,
    preservedRows: [legacyRow.requestId, unknownRecord.key],
    pageErrors,
  }, null, 2));
} finally {
  await context?.close();
  await browser?.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

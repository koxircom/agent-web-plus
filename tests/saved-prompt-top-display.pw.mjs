import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const session = {
  id: 'saved-prompt-display-fixture',
  cwd: '/isolated',
  name: '保留消息展示验证',
  path: '/isolated/session.jsonl',
  created: '2026-11-25',
  modified: '2026-11-25',
  messageCount: 0,
  firstMessage: '',
};
const model = { provider: 'openai', modelId: 'gpt-6.1-sol', id: 'gpt-6.1-sol' };
const context = { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, thinkingLevel: 'off', model };
const fixtureRow = {
  requestId: 'synthetic-staged-prompt',
  sessionId: session.id,
  message: '合成原文第一行\n合成原文第二行，保持不变。',
  images: [{
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5QAAAABJRU5ErkJggg==',
    mimeType: 'image/png',
  }],
  status: 'staged',
  createdAt: 1795564800000,
};
const fixtureQueueRow = {
  requestId: 'synthetic-accepted-queue-backup',
  sessionId: session.id,
  message: '已接收的队列原文仍显示待核对状态。',
  images: fixtureRow.images,
  status: 'accepted',
  streamingBehavior: 'followUp',
  createdAt: fixtureRow.createdAt + 1,
};

const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ChatWindow } from './components/ChatWindow';
      import { I18nProvider } from './hooks/useI18n';
      const session = ${JSON.stringify(session)};
      createRoot(document.getElementById('root')).render(
        <I18nProvider initialLocale="zh-CN">
          <ChatWindow session={session} newSessionCwd={null} newSessionDraftKey={null} />
        </I18nProvider>
      );
    `,
  },
  bundle: true,
  write: false,
  loader: { '.css': 'empty' },
  outfile: 'saved-prompt-display-fixture.js',
  format: 'iife',
  alias: { '@': root },
  define: { 'process.env.NODE_ENV': '"development"' },
});

let mode = 'ready';
let origin = '';
let sessionReads = 0;
const heldSessionResponses = [];
const promptPosts = [];
const externalRequests = [];
const apiRequests = [];
const streams = new Set();

function json(response, status, value) {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(value));
}

function releaseHeldSession(response) {
  const index = heldSessionResponses.indexOf(response);
  if (index >= 0) heldSessionResponses.splice(index, 1);
  json(response, 200, {
    sessionId: session.id,
    info: session,
    tree: [],
    leafId: null,
    totalActiveMs: 0,
    context,
    running: false,
    state: { isStreaming: false, isPromptRunning: false, model, thinkingLevel: 'off', queuedMessages: { steering: [], followUp: [] } },
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, origin || 'http://127.0.0.1');
  apiRequests.push(`${request.method} ${url.pathname}${url.search}`);
  if (url.pathname === '/fixture.js') {
    response.setHeader('content-type', 'text/javascript');
    response.end(bundle.outputFiles[0].text);
    return;
  }

  if (url.pathname === `/api/sessions/${session.id}`) {
    sessionReads += 1;
    if (mode === 'loading') {
      heldSessionResponses.push(response);
      request.on('close', () => {
        const index = heldSessionResponses.indexOf(response);
        if (index >= 0) heldSessionResponses.splice(index, 1);
      });
      return;
    }
    if (mode === 'error') {
      json(response, 503, { error: 'Synthetic session read failure' });
      return;
    }
    releaseHeldSession(response);
    return;
  }

  if (url.pathname === `/api/sessions/${session.id}/state`) {
    json(response, 200, { running: false, state: { isStreaming: false, isPromptRunning: false, model, thinkingLevel: 'off', queuedMessages: { steering: [], followUp: [] } } });
    return;
  }

  const agentPath = `/api/agent/${session.id}`;
  if (url.pathname === `${agentPath}/events`) {
    response.setHeader('content-type', 'text/event-stream');
    response.setHeader('cache-control', 'no-cache');
    streams.add(response);
    request.on('close', () => streams.delete(response));
    response.write(`data: ${JSON.stringify({ type: 'connected', isStreaming: false, pendingExtensionUiIds: [] })}\n\n`);
    return;
  }

  if (url.pathname === agentPath && request.method === 'GET') {
    if (url.searchParams.has('requestId')) {
      json(response, 200, { status: 'staged' });
      return;
    }
    if (url.searchParams.has('interactions')) {
      json(response, 200, { uncommittedPrompts: [], pendingExtensionUiRequests: [] });
      return;
    }
    json(response, 200, { running: false, state: { isStreaming: false, isPromptRunning: false, model, thinkingLevel: 'off', queuedMessages: { steering: [], followUp: [] }, pendingExtensionUiRequests: [] } });
    return;
  }

  if (url.pathname === agentPath && request.method === 'POST') {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    promptPosts.push(JSON.parse(raw));
    json(response, 409, { error: 'Synthetic fixture rejects writes' });
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    json(response, 200, {
      success: true,
      data: {},
      models: { 'openai:gpt-6.1-sol': 'GPT-6.1 Sol' },
      modelList: [],
      skills: [],
      tools: [],
      running: false,
      isStreaming: false,
      pendingExtensionUiRequests: [],
    });
    return;
  }

  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><html data-theme="dark"><head><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
});

let browser;
const pageErrors = [];
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] });

  async function openFixture({ state, row } = {}) {
    mode = state ?? 'ready';
    sessionReads = 0;
    apiRequests.length = 0;
    const browserContext = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true });
    await browserContext.addInitScript(seed => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
      const rows = Array.isArray(seed) ? seed : seed ? [seed] : [];
      if (rows.length) sessionStorage.setItem('pi-web:unconfirmed-prompts-v1', JSON.stringify(rows));
    }, row ?? null);
    const page = await browserContext.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).origin !== origin) externalRequests.push(request.url());
    });
    await page.goto(origin);
    return { browserContext, page };
  }

  // No retained row: the empty conversation stays quiet and does not expose the composer history button.
  {
    const { browserContext, page } = await openFixture({ state: 'ready' });
    try {
      await page.waitForFunction(() => document.querySelector('[data-pi-native-scroll-owner]') || document.querySelector('[data-session-load-state="error"]'), {}, { timeout: 10000 });
    } catch (error) {
      console.error(JSON.stringify({ phase: 'no-history-load', body: await page.locator('body').innerText(), sessionReads, apiRequests, pageErrors }));
      throw error;
    }
    assert.ok(await page.locator('[data-pi-native-scroll-owner]').count() > 0, 'the synthetic session fixture should load the native chat view');
    assert.equal(await page.getByText('以下是本会话保留的原文，发送状态仍需核对。', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '已保留消息' }).count(), 0);
    await browserContext.close();
  }

  // A staged synthetic row does not create the old top panel; the composer history entry still opens it.
  {
    const { browserContext, page } = await openFixture({ state: 'ready', row: [fixtureRow, fixtureQueueRow] });
    await page.locator('[data-pi-native-scroll-owner]').waitFor({ state: 'attached', timeout: 10000 });
    const menuButton = page.getByRole('button', { name: '已保留消息' });
    await menuButton.waitFor({ state: 'visible' });
    assert.equal(await page.getByText('以下是本会话保留的原文，发送状态仍需核对。', { exact: true }).count(), 0);
    const queueBackup = page.locator(`[data-retained-request-id="${fixtureQueueRow.requestId}"]`);
    await queueBackup.waitFor({ state: 'visible' });
    await queueBackup.getByText('等待队列确认', { exact: true }).waitFor();
    await menuButton.click();
    const dialog = page.getByRole('dialog', { name: '已保留消息' });
    const row = dialog.locator(`[data-pi-saved-prompt="${fixtureRow.requestId}"]`);
    await row.waitFor();
    assert.equal(await row.getByRole('button', { name: '恢复未发送消息' }).count(), 1);
    await row.locator('details > summary').click();
    await row.getByText('合成原文第一行\n合成原文第二行，保持不变。', { exact: true }).waitFor();
    const attachment = row.getByRole('link', { name: '下载图片 1' });
    assert.match(await attachment.getAttribute('href'), /^data:application\/octet-stream;base64,/);
    const storedRows = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pi-web:unconfirmed-prompts-v1') || '[]'));
    assert.equal(storedRows.find(row => row.requestId === fixtureRow.requestId)?.message, fixtureRow.message);
    assert.deepEqual(storedRows.find(row => row.requestId === fixtureRow.requestId)?.images, fixtureRow.images);
    assert.equal(storedRows.find(row => row.requestId === fixtureRow.requestId)?.status, 'staged');
    assert.equal(storedRows.find(row => row.requestId === fixtureQueueRow.requestId)?.status, 'accepted');
    assert.deepEqual(promptPosts, [], 'the recovery action was not invoked and no prompt was sent');
    await browserContext.close();
  }

  // While session loading is held, the normal loading copy and composer recovery entry remain visible.
  {
    const { browserContext, page } = await openFixture({ state: 'loading', row: fixtureRow });
    await page.waitForFunction(() => document.querySelector('[data-session-load-state="loading"]') !== null);
    await page.waitForFunction(() => document.querySelector('button[aria-label="已保留消息"]') !== null);
    assert.equal(await page.getByText('正在加载会话...', { exact: true }).count(), 1);
    assert.equal(await page.getByText('以下是本会话保留的原文，发送状态仍需核对。', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '已保留消息' }).count(), 1);
    await browserContext.close();
  }

  // A synthetic read error retains the native error message, retry/new-session controls, and composer menu.
  {
    const { browserContext, page } = await openFixture({ state: 'error', row: fixtureRow });
    await page.locator('[data-session-load-state="error"]').waitFor();
    await page.getByRole('button', { name: '重新加载会话' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '新建' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '已保留消息' }).waitFor({ state: 'visible' });
    assert.equal(await page.getByText('会话加载失败', { exact: true }).count(), 1);
    assert.equal(await page.getByText('以下是本会话保留的原文，发送状态仍需核对。', { exact: true }).count(), 0);
    assert.deepEqual(promptPosts, [], 'fixture never sends a prompt');
    await browserContext.close();
  }

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, [], 'all browser requests remain inside the local fixture');
  console.log(JSON.stringify({ status: 'passed', scenarios: ['no-history', 'history-with-attachment', 'loading-with-history', 'error-with-history'], promptPosts: promptPosts.length, externalRequests, pageErrors }, null, 2));
} finally {
  for (const response of [...heldSessionResponses]) response.destroy();
  for (const response of streams) response.end();
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

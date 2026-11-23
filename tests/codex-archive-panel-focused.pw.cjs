'use strict';
// Isolated browser regression: the mock is not a Desktop or deployment receipt.
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const bundle = await esbuild.build({
    stdin: {
      contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {CodexArchivedPanel} from './components/CodexArchivedPanel'; createRoot(document.getElementById('root')).render(<CodexArchivedPanel/>);`,
      loader: 'tsx', resolveDir: root,
    },
    nodePaths: (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
    bundle: true, write: false, format: 'iife', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ headless: true, ...(process.env.CI_BROWSER_PATH ? { executablePath: process.env.CI_BROWSER_PATH } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const conn = 'cc_00000000-0000-4000-8000-000000000001';
  const id = n => `codex:${conn}:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let rows = [{ id: id(1), name: '已归档测试一', cwd: '/fixture', archived: true }, { id: id(2), name: '已归档测试二', cwd: '/fixture', archived: true }];
  let writes = 0, simulateLostReply = false;
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>` });
    if (u.pathname === '/api/execution-engines/connections') return route.fulfill({ json: { registry: { revision: 7, selectedConnectionId: conn, connections: [{ id: conn, name: '隔离 Codex', enabled: true }] } } });
    if (u.pathname === '/api/sessions' && request.method() === 'GET') {
      assert.equal(u.searchParams.get('connectionId'), conn);
      assert.equal(u.searchParams.get('archived'), 'true');
      const offset = Number(u.searchParams.get('offset'));
      return route.fulfill({ json: { sessions: rows.slice(offset, offset + 100), unavailableHosts: [] } });
    }
    if (u.pathname.startsWith('/api/sessions/') && request.method() === 'PATCH') {
      const sessionId = decodeURIComponent(u.pathname.slice('/api/sessions/'.length));
      const body = request.postDataJSON();
      assert.deepEqual(body, { action: 'unarchive', expectedSource: { connectionId: conn, registryRevision: 7 } });
      writes++;
      if (simulateLostReply) return route.abort('failed');
      rows = rows.filter(row => row.id !== sessionId);
      return route.fulfill({ json: { ok: true, accepted: true, source: body.expectedSource, session: { id: sessionId, archived: false } } });
    }
    throw new Error(`unexpected fixture request ${request.method()} ${u.pathname}`);
  });
  try {
    await page.goto('http://fixture.local/');
    await page.getByText('已归档测试一').waitFor();
    // The Pi archive owner selects this class and replaces its contents.
    assert.equal(await page.locator('.codex-archived-panel.pi-enh-archived-panel').count(), 0);
    await page.locator(`[data-session-id="${id(1)}"]`).getByRole('button', { name: '还原' }).click();
    await page.getByText('已归档测试一').waitFor({ state: 'hidden' });
    assert.equal(writes, 1);
    rows.push({ id: id(3), name: 'Desktop 新归档', cwd: '/fixture', archived: true });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByText('Desktop 新归档').waitFor();
    simulateLostReply = true;
    await page.locator(`[data-session-id="${id(2)}"]`).getByRole('button', { name: '还原' }).click();
    await page.getByText('上次还原结果未知；不会自动重发。').waitFor();
    assert.equal(await page.locator(`[data-session-id="${id(2)}"] button`).isDisabled(), true);
    assert.equal(writes, 2);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, viewport: '390x844 touch', checks: ['native receipt', 'external archive refresh', 'unknown outcome locked'], fixture: true }));
  } finally { await context.close(); await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });

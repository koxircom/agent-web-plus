import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url), { chromium } = require('playwright');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-owner-browser-'));
const password = crypto.randomUUID();
const reserve = net.createServer();
await new Promise((resolve, reject) => { reserve.once('error', reject); reserve.listen(0, '127.0.0.1', resolve); });
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let child, browser, serverLog = '';

try {
  child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: scratch, PI_AGENT_DIR: scratch, PI_WEB_PASSWORD: password,
      NEXT_TELEMETRY_DISABLED: '1', PI_WEB_MAINTENANCE_HOLD: '1', PI_WEB_LOCAL_CODEX_AUTOSTART: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', data => { serverLog += data; });
  child.stderr.on('data', data => { serverLog += data; });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw Error('isolated server exited: ' + serverLog.slice(-400));
    try { if ((await fetch(origin + '/login')).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, 'isolated server started');
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const results = [];
  for (const engine of ['pi', 'codex']) {
    const sid = engine === 'codex' ? 'codex:01901234-5678-7000-8000-000000000001' : '01901234-5678-7000-8000-000000000002';
    const model = { provider: engine === 'pi' ? 'fixture' : 'codex', modelId: 'fixture', id: 'fixture' };
    let currentMode = 'normal', revision = 1, prompts = 0, writes = 0;
    const statuses = () => [{ key: 'composer-modes', text: JSON.stringify({ version: 1, mode: currentMode,
      ...(engine === 'codex' ? { revision, capabilities: { plan: true, goal: true } } : {}) }) }];
    const agentState = () => ({ isStreaming: false, isPromptRunning: false, model, thinkingLevel: 'high',
      extensionStatuses: statuses(), queuedMessages: { steering: [], followUp: [] } });
    const info = { id: sid, path: '/workspace/work', cwd: '/workspace/work', name: '受控模式测试',
      firstMessage: '受控测试', created: '2026-01-01', modified: '2026-01-01', messageCount: 1 };
    const contexts = [], pages = [], errors = [], hidden = [false, false];
    try {
      for (let index = 0; index < 2; index++) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' });
        contexts.push(context);
        const token = 'v1.' + (Math.floor(Date.now() / 1000) + 3600) + '.' + crypto.randomBytes(16).toString('hex');
        await context.addCookies([{ name: 'pi_web_session', value: token + '.' + crypto.createHmac('sha256', password).update('pi-web-session:' + token).digest('hex'), url: origin }]);
        await context.route('**/*', async route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin) return route.abort('blockedbyclient');
          if (!url.pathname.startsWith('/api/')) return route.continue();
          const reply = (data, status = 200) => route.fulfill({ status, json: data });
          const agent = url.pathname.match(/^\/api\/agent\/([^/]+)(\/events|\/lease)?$/);
          if (agent && decodeURIComponent(agent[1]) === sid) {
            if (agent[2] === '/events') {
              if (hidden[index]) return route.abort('blockedbyclient');
              const cursor = url.searchParams.get('cursor'), seen = cursor ? Number(cursor.split(':').at(-1)) : -1;
              const events = seen < 0 ? [{ type: 'connected', isStreaming: false, pendingExtensionUiIds: [] }] : [];
              if (seen >= 0 && seen < revision) events.push({ type: 'extension_ui_request', id: 'mode-' + revision, method: 'setStatus', statusKey: 'composer-modes', statusText: statuses()[0].text });
              return reply({ reset: seen < 0, epoch: 'fixture', cursor: 'fixture:' + revision, events });
            }
            if (agent[2] === '/lease') return reply({ renewed: 1 });
            if (request.method() === 'GET') {
              if (url.searchParams.has('interactions')) return reply({ pendingExtensionUiRequests: [], uncommittedPrompts: [] });
              if (url.searchParams.has('inbox')) return reply({ uncommittedPrompts: [] });
              return reply({ running: false, runtimeAlive: true, state: agentState() });
            }
            let body = {}; try { body = request.postDataJSON() || {}; } catch {}
            if (body.type === 'set_composer_mode') { writes++; currentMode = body.mode; revision++; return reply({ success: true, data: { extensionStatuses: statuses() } }); }
            if (body.type === 'prompt') prompts++;
            if (['get_commands', 'get_tools'].includes(body.type)) return reply({ success: true, data: [] });
            if (body.type === 'get_state') return reply({ success: true, data: agentState() });
            return reply({ error: 'unexpected write' }, 403);
          }
          if (url.pathname === '/api/sessions/' + encodeURIComponent(sid) + '/state') return reply({ running: false, runtimeAlive: true, state: agentState() });
          if (url.pathname === '/api/sessions/' + encodeURIComponent(sid)) return reply({ sessionId: sid, info, tree: [], leafId: null,
            totalActiveMs: 0, context: { messages: [{ role: 'user', content: [{ type: 'text', text: '受控会话' }], timestamp: 1 }],
              entryIds: ['entry'], oldestEntryId: null, hasMore: false, thinkingLevel: 'high', model } });
          if (url.pathname === '/api/sessions') return reply({ sessions: [info] });
          if (url.pathname === '/api/agent/running') return reply({ runningSessionIds: [], completionNotificationSuppressedSessionIds: [], sessionListVersion: 1 });
          if (url.pathname === '/api/models') return reply({ models: {}, modelList: [], defaultModel: model });
          if (url.pathname === '/api/execution-engines') return reply({ defaultEngine: engine, codex: { enabled: true, url: origin + '/fixture' } });
      if (url.pathname === '/api/execution-engines/connections') return reply({ registry: { revision: 1, selectedConnectionId: 'legacy', connections: [{ id: 'legacy', name: 'Local Codex', enabled: true, url: origin + '/fixture' }] } });
          if (url.pathname === '/api/execution-engines/check') return reply({ connected: true, projects: [{ cwd: '/workspace/work' }] });
          if (url.pathname === '/api/enhancement-state') return route.fulfill({ status: 200, headers: { 'x-pi-enhancement-state': 'absent' } });
          if (request.method() !== 'GET' && request.method() !== 'HEAD') return reply({ error: 'unexpected write' }, 403);
          return reply({ success: true, data: {}, skills: [], tools: [], models: [], sessions: [], projects: [] });
        });
        const page = await context.newPage(); pages.push(page); page.on('pageerror', e => errors.push(e.name));
        await page.goto(origin + '/?engine=' + engine + '&session=' + encodeURIComponent(sid));
        await page.waitForFunction(id => document.querySelector('[data-pi-native-scroll-owner]')?.getAttribute('data-pi-native-scroll-owner') === id, sid, { timeout: 30000 });
        await page.waitForFunction(() => Boolean(document.querySelector('[data-pi-native-composer-host="true"]') && window.__PI_NATIVE_COMPOSER_MODE_STORE__), { timeout: 30000 });
        await page.evaluate(() => { localStorage.setItem('pi-enh-settings-v1', JSON.stringify({ features: { 'composer-modes': { enabled: false } } })); window.dispatchEvent(new Event('pi-enh-settings-changed')); });
      }
      assert.equal(await pages[0].evaluate(async (id) => {
        const res = await fetch('/api/agent/' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'set_composer_mode', mode: 'plan' }) });
        const data = await res.json().catch(() => null);
        const text = data?.data?.extensionStatuses?.[0]?.text;
        if (text) window.__PI_NATIVE_COMPOSER_MODE_STORE__?.commitEvent(id, JSON.parse(text));
        return Boolean(res.ok && data?.success);
      }, sid), true);
      for (const page of pages) await page.locator('[data-pi-native-disabled-mode-notice="true"]').waitFor({ timeout: 15000 });
      assert.equal(await pages[1].evaluate(id => window.__PI_NATIVE_COMPOSER_MODE_STORE__.get(id).mode, sid), 'plan');
      await pages[1].locator('[data-pi-native-disabled-mode-notice="true"]').getByRole('button', { name: '退出只读计划模式' }).click();
      for (const page of pages) await page.locator('[data-pi-native-disabled-mode-notice="true"]').waitFor({ state: 'detached', timeout: 15000 });
      // A hidden page closes its event transport and misses the next mode event.
      hidden[1] = true;
      await pages[1].evaluate(() => {
        window.__modeFixtureHidden = true;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__modeFixtureHidden ? 'hidden' : 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      assert.equal(await pages[0].evaluate(async (id) => {
        const res = await fetch('/api/agent/' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'set_composer_mode', mode: 'plan' }) });
        const data = await res.json().catch(() => null);
        const text = data?.data?.extensionStatuses?.[0]?.text;
        if (text) window.__PI_NATIVE_COMPOSER_MODE_STORE__?.commitEvent(id, JSON.parse(text));
        return Boolean(res.ok && data?.success);
      }, sid), true);
      await pages[0].locator('[data-pi-native-disabled-mode-notice="true"]').waitFor({ timeout: 15000 });
      await pages[1].waitForTimeout(300);
      assert.equal(await pages[1].evaluate(id => window.__PI_NATIVE_COMPOSER_MODE_STORE__.get(id).mode, sid), 'normal');
      hidden[1] = false;
      await pages[1].evaluate(() => { window.__modeFixtureHidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await pages[1].locator('[data-pi-native-disabled-mode-notice="true"]').waitFor({ timeout: 15000 });
      await pages[0].locator('[data-pi-native-disabled-mode-notice="true"]').getByRole('button', { name: '退出只读计划模式' }).click();
      for (const page of pages) await page.locator('[data-pi-native-disabled-mode-notice="true"]').waitFor({ state: 'detached', timeout: 15000 });
      assert.equal(currentMode, 'normal'); assert.equal(writes, 4); assert.equal(prompts, 0); assert.deepEqual(errors, []);
      results.push({ engine, pages: 2, crossPageEvents: true, hiddenReconnect: true, restored: true, writes, prompts });
    } finally { for (const context of contexts) await context.close(); }
  }
  console.log(JSON.stringify({ status: 'passed', results }));
} finally {
  if (browser) await browser.close();
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); }
  fs.rmSync(scratch, { recursive: true, force: true });
}

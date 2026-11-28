import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `import React from 'react'; import { createRoot } from 'react-dom/client'; import { ChatInput } from './components/ChatInput'; import { I18nProvider } from './hooks/useI18n'; const query = new URLSearchParams(location.search); createRoot(document.getElementById('root')).render(<I18nProvider><ChatInput executionEngine={query.get('engine') === 'pi' ? 'pi' : 'codex'} draftKey={query.get('session')} isStreaming={false} onSend={()=>{}} onAbort={()=>{}} model={{provider:'codex',modelId:'gpt-6.1-sol'}} /></I18nProvider>);`,
  },
  bundle: true,
  write: false,
  nodePaths: [path.join(root, 'node_modules')],
  loader: { '.css': 'empty', '.woff2': 'empty', '.svg': 'text', '.png': 'empty' },
  format: 'iife',
  platform: 'browser',
  plugins: [{ name: 'css-module-stub', setup(build) {
    build.onResolve({ filter: /\.module\.css$/ }, args => ({ path: args.path, namespace: 'css-module-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'css-module-stub' }, () => ({ contents: 'export default {};', loader: 'js' }));
  } }],
  alias: { '@': root },
  define: { 'process.env.NODE_ENV': '"development"' },
});

const globals = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8').split('[data-theme="mist"]')[0].replace(/^@(?:import|source).*$/gm, '').replace(/@theme\s*\{[^}]*\}/s, '');
const css = globals + fs.readFileSync(path.join(root, 'app/composer.css'), 'utf8') + fs.readFileSync(path.join(root, 'components/ComposerQueue.css'), 'utf8');
const errors = [];
let base;
let browser;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, base);
  const json = (value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.pathname === '/bundle.js') {
    res.setHeader('content-type', 'text/javascript');
    return res.end(bundle.outputFiles[0].text);
  }
  if (url.pathname === '/enhancements.js') {
    res.setHeader('content-type', 'text/javascript');
    return res.end(fs.readFileSync(path.join(root, 'public/pi-web-enhancements.js')));
  }
  if (url.pathname.startsWith('/icons/')) { res.statusCode = 503; return res.end('fixture has no external icon assets'); }
  if (url.pathname.startsWith('/api/')) return json({ success: true, data: {}, sessions: [], projects: [], skills: [], commands: [], modelList: [], runningSessionIds: [], completionNotificationSuppressedSessionIds: [] });
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(`<html class="dark" data-theme="dark"><head><style>${css}*{box-sizing:border-box}body{margin:0;background:var(--bg);font-family:sans-serif}#root{max-width:820px;margin:80px auto}</style></head><body><div id="root"></div><script src="/bundle.js"></script><script src="/enhancements.js"></script></body></html>`);
});

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
  const width = Number(process.env.GOAL_TEST_WIDTH || 390);
  const page = await browser.newPage({ viewport: { width, height: 844 }, locale: 'zh-CN' });
  page.on('pageerror', (error) => errors.push(error.message));
  const engine = process.env.GOAL_TEST_ENGINE || 'codex';
  const sessionId = `${engine}:goal-stack-${crypto.randomUUID()}`;
  await page.addInitScript(() => { localStorage.setItem('pi-locale', 'zh-CN'); localStorage.setItem('pi-theme', 'dark'); });
  await page.goto(`${base}/?engine=${engine}&session=${encodeURIComponent(sessionId)}`);
  await page.locator('[data-pi-native-composer-host="true"]').waitFor();
  await page.waitForFunction(() => typeof window.__PI_ENH_SET_COMPOSER_MODE_STATE__ === 'function');

  const goal = '原生目标应与队列共用一个容器，并继续处理很长的目标内容，保证操作按钮不会被文本挤出视口。'.repeat(4);
  const snapshot = { version: 1, mode: 'normal', goalKnown: true, goal, goalStatus: 'active', goalIdentity: { objective: goal, createdAt: 42 }, capabilities: { goal: true, plan: true } };
  await page.evaluate(({ sessionId, snapshot }) => window.__PI_ENH_SET_COMPOSER_MODE_STATE__(sessionId, snapshot), { sessionId, snapshot });
  const frame = page.locator('.chat-composer-stack-frame');
  const goalRow = page.locator('.chat-composer-goal-summary');
  await goalRow.waitFor();
  await frame.waitFor();
  const frameColor = await frame.evaluate((el) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
  assert.deepEqual(frameColor, [45, 45, 45], 'dark shared frame matches the supplied native Codex reference');
  assert.equal(await frame.getAttribute('data-has-queue'), null, 'goal-only frame does not claim to contain queue rows');
  assert.equal(await page.locator('.chat-composer-goal-host').evaluate((el) => getComputedStyle(el).borderTopWidth), '0px', 'goal-only frame has no separator before the first row');
  assert.equal(await goalRow.locator('.chat-composer-goal-text').innerText(), goal);
  assert(await goalRow.getByRole('button', { name: '删除目标' }).isVisible());
  assert.deepEqual(await goalRow.locator('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))), ['删除目标', '暂停目标', '展开目标详情'], 'goal actions follow the native reference order');
  await goalRow.getByRole('button', { name: '展开目标详情' }).click();
  assert.equal(await goalRow.getByRole('region', { name: '目标详情' }).innerText(), goal);
  await goalRow.getByRole('button', { name: '收起目标详情' }).click();
  assert.equal(await goalRow.getByRole('region', { name: '目标详情' }).count(), 0);
  const composerBg = await page.locator('.chat-composer-card').evaluate((el) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
  assert.deepEqual(composerBg, [54, 54, 54], 'dark composer card stays elevated above recessed tray');
  const geometry = await frame.evaluate((el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const card = document.querySelector('.chat-composer-card')?.getBoundingClientRect();
    const host = el.querySelector('.chat-composer-goal-host'), rowEl = el.querySelector('.chat-composer-goal-summary'), row = rowEl.getBoundingClientRect();
    return { borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth], radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius], seamGap: card ? Math.abs(card.top - rect.bottom) : null, left: rect.left, right: rect.right, hostLeft: host.getBoundingClientRect().left, hostRight: host.getBoundingClientRect().right, rowLeft: row.left, rowRight: row.right, rowCssWidth: getComputedStyle(rowEl).width, rowBoxSizing: getComputedStyle(rowEl).boxSizing, buttons: Array.from(rowEl.querySelectorAll('button'), child => { const r=child.getBoundingClientRect(); return { left:r.left, right:r.right, top:r.top, bottom:r.bottom }; }), children: Array.from(rowEl.children, child => ({ cls: child.className?.baseVal || child.className, left: child.getBoundingClientRect().left, right: child.getBoundingClientRect().right, width: getComputedStyle(child).width, minWidth: getComputedStyle(child).minWidth, flex: getComputedStyle(child).flex })), width: document.documentElement.scrollWidth };
  });
  assert.deepEqual(geometry.borders, ['1px', '1px', '0px', '1px']);
  assert.deepEqual(geometry.radii, ['14px', '14px', '0px', '0px']);
  assert(geometry.seamGap !== null && geometry.seamGap <= 1, JSON.stringify(geometry));
  assert(geometry.rowLeft >= geometry.left && geometry.rowRight <= geometry.right, JSON.stringify(geometry));
  assert(geometry.buttons.every((r, i, all) => r.left >= geometry.left && r.right <= geometry.right && (i === 0 || all[i-1].right <= r.left)), JSON.stringify(geometry));
  assert.equal(geometry.width, width);
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.chat-composer-stack-frame').count(), 1, 'goal portal settles without repeated frame creation');

  const shortGoal = '接下来完成上面6点就可以了。不要做多余的事情';
  await page.evaluate(({ sessionId, snapshot, shortGoal }) => window.__PI_ENH_SET_COMPOSER_MODE_STATE__(sessionId, { ...snapshot, goal: shortGoal, goalElapsedMs: 7755000 }), { sessionId, snapshot, shortGoal });
  const timer = goalRow.locator('.chat-composer-goal-timer');
  await timer.waitFor();
  assert.equal(await timer.innerText(), '2h 9m 15s', 'elapsed time uses the native Codex format');
  const timing = await goalRow.evaluate(el => {
    const text = el.querySelector('.chat-composer-goal-text').getBoundingClientRect();
    const timer = el.querySelector('.chat-composer-goal-timer');
    const rect = timer.getBoundingClientRect();
    return { gap: rect.left - text.right, separator: getComputedStyle(timer, '::before').content };
  });
  assert(timing.gap >= 0 && timing.gap <= 8, JSON.stringify(timing));
  assert(timing.separator.includes('•'), 'elapsed time is separated from the goal by a bullet');
  await page.evaluate(({ sessionId, snapshot }) => window.__PI_ENH_SET_COMPOSER_MODE_STATE__(sessionId, snapshot), { sessionId, snapshot });

  const setModesEnabled = (enabled) => page.evaluate((enabled) => {
    const settings = JSON.parse(localStorage.getItem('pi-enh-settings-v1') || '{}');
    settings.features = { ...(settings.features || {}), 'composer-modes': { enabled } };
    localStorage.setItem('pi-enh-settings-v1', JSON.stringify(settings));
    window.dispatchEvent(new Event('pi-native-composer-preferences-change'));
  }, enabled);
  await setModesEnabled(false);
  await page.waitForFunction(() => !document.querySelector('[data-pi-native-goal-row]'));
  assert.equal(await frame.count(), 0, 'unmounting native mode controls clears the empty goal frame');
  await setModesEnabled(true);
  await goalRow.waitFor();
  assert.equal(await frame.count(), 1, 'remounting native mode controls restores the goal in one frame');
  assert.equal(await goalRow.locator('.chat-composer-goal-text').innerText(), goal);
  const inputHandle = page.locator('.chat-composer-resizer');
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.chat-composer-resizer-line')).opacity) === 0);
  const inputHandleBox = await inputHandle.boundingBox();
  await page.mouse.move(inputHandleBox.x + inputHandleBox.width / 2, inputHandleBox.y + inputHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(inputHandleBox.x + inputHandleBox.width / 2, inputHandleBox.y + inputHandleBox.height / 2 - 24, { steps: 4 });
  await page.waitForFunction(() => document.querySelector('.chat-composer-resizer')?.classList.contains('chat-composer-resizing'));
  await page.waitForTimeout(180);
  const activeInputStyle = await inputHandle.evaluate((el) => ({ outline: getComputedStyle(el).outlineStyle, opacity: Number(getComputedStyle(el.querySelector('.chat-composer-resizer-line')).opacity) }));
  assert.equal(activeInputStyle.outline, 'none', 'real input pointer drag has no focus border');
  assert(activeInputStyle.opacity > 0.9, 'real input pointer drag displays the line');
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('.chat-composer-resizer')?.classList.contains('chat-composer-resizing'));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ status: 'passed', viewport: width, scope: 'native ChatInput goal-only portal, frame geometry, mode-control unmount/remount, real input resize pointer state', borders: geometry.borders, goalOnlySeparator: '0px', inputDragOutline: activeInputStyle.outline, inputDragLineOpacity: activeInputStyle.opacity, pageErrors: errors }));
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

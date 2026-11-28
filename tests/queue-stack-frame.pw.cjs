const { buildSync } = require('esbuild');
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const root = path.resolve(__dirname, '..');
const bundle = buildSync({ entryPoints: [path.join(__dirname, 'queue-stack-frame.fixture.tsx')], bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', alias: { '@': root }, nodePaths: [path.join(root, 'node_modules')], loader: { '.css': 'empty' } }).outputFiles[0].text;
const styles = ['components/ComposerQueue.css', 'app/composer.css'].map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
(async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox'] });
    for (const engine of (process.env.QUEUE_FRAME_ENGINE ? [process.env.QUEUE_FRAME_ENGINE] : ['pi', 'codex'])) for (const width of (process.env.QUEUE_FRAME_WIDTH ? [Number(process.env.QUEUE_FRAME_WIDTH)] : [320, 390, 768, 1024, 1440])) for (const count of [12, 1, 0]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.on('pageerror', error => console.error('PAGEERROR', error.stack || error.message));
      page.on('console', message => { if (message.type() === 'error') console.error('BROWSERERROR', message.text()); });
      await page.route('**/*', route => route.abort());
      await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>:root{--border:#666;--bg-panel:#222;--text:#fff;--text-muted:#aaa;--accent:#4af}*{box-sizing:border-box}body{margin:0;background:#111}${styles}</style><div id="root"></div>`);
      await page.evaluate(() => {
        window.__QUEUE_FIXTURE_ACTIONS__ = [];
        window.__QUEUE_FIXTURE_REQUESTS__ = [];
        window.fetch = async (_url, init) => {
          const command = JSON.parse(init?.body || '{}');
          window.__QUEUE_FIXTURE_REQUESTS__.push(command);
          if (command.type === 'get_queue_actions') {
            const count = window.__QUEUE_FIXTURE_COUNT__ || 12;
            return Response.json({ success: true, data: { version: 2, reorder: false, steering: [], followUp: Array.from({ length: count }, (_, index) => ({ token: `fixture-token-${index}`, text: `合成排队消息 ${index + 1}`, imageCount: 0, status: 'ready' })) } });
          }
          if (command.type === 'delete_queued_message') window.__QUEUE_FIXTURE_ACTIONS__.push(command);
          return Response.json({ success: true, data: { version: 2 } });
        };
      });
      await page.evaluate(({ engine, count }) => { window.__QUEUE_FIXTURE_ENGINE__ = engine; window.__QUEUE_FIXTURE_COUNT__ = count; }, { engine, count });
      await page.addScriptTag({ content: bundle });
      const queue = page.locator('.pi-enh-queue-list');
      const goal = page.locator('.chat-composer-goal-host');
      const frame = page.locator('.chat-composer-stack-frame');
      const queueHandle = page.locator('.pi-enh-queue-resizer');
      const inputHandle = page.locator('.chat-composer-resizer');
      await frame.waitFor({ state: 'visible', timeout: 5000 });
      await page.getByRole('button', { name: '暂停目标' }).waitFor({ state: 'visible' });
      const stableRenderCount = await page.evaluate(() => window.__QUEUE_FIXTURE_RENDER_COUNT__);
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => window.__QUEUE_FIXTURE_RENDER_COUNT__), stableRenderCount, 'portal ref update settles without rerendering in a loop');
      await page.mouse.move(0, 0);
      const handleGeometry = await page.evaluate(() => {
        const metrics = selector => { const el = document.querySelector(selector), line = el?.querySelector('span'); const r = el?.getBoundingClientRect(); return { width: r?.width, height: r?.height, idleOpacity: line ? getComputedStyle(line).opacity : null }; };
        return { queue: metrics('.pi-enh-queue-resizer'), input: metrics('.chat-composer-resizer') };
      });
      assert.equal(handleGeometry.input.width, 64); assert.equal(handleGeometry.input.height, 20);
      assert.equal(handleGeometry.input.idleOpacity, '0', 'input handle line stays hidden at rest');
      if (count > 0) {
        assert.equal(handleGeometry.queue.width, 64); assert.equal(handleGeometry.queue.height, 20);
        assert.equal(handleGeometry.queue.idleOpacity, '0', 'queue handle line stays hidden at rest');
        await queueHandle.hover();
        await page.waitForTimeout(180);
        assert(Number(await queueHandle.locator('.pi-enh-queue-resizer-line').evaluate(el => getComputedStyle(el).opacity)) > 0, 'queue line appears on mouse hover');
        await page.mouse.move(0, 0);
        await page.waitForTimeout(180);
        assert.equal(await queueHandle.locator('.pi-enh-queue-resizer-line').evaluate(el => getComputedStyle(el).opacity), '0', 'queue line hides after hover ends');
      }
      await inputHandle.hover();
      await page.waitForTimeout(180);
      assert(Number(await inputHandle.locator('.chat-composer-resizer-line').evaluate(el => getComputedStyle(el).opacity)) > 0, 'input line appears on mouse hover');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(180);
      assert.equal(await inputHandle.locator('.chat-composer-resizer-line').evaluate(el => getComputedStyle(el).opacity), '0', 'input line hides after hover ends');
      await page.keyboard.press('Tab');
      const focusHandle = count > 0 ? queueHandle : inputHandle;
      await focusHandle.focus();
      assert(await focusHandle.evaluate(el => el.matches(':focus-visible')), 'keyboard-focused handle uses focus-visible');
      assert.equal(await focusHandle.evaluate(el => getComputedStyle(el).outlineWidth), '2px', 'keyboard focus retains a visible outline');
      await focusHandle.evaluate(el => el.classList.add(el.classList.contains('pi-enh-queue-resizer') ? 'pi-enh-queue-resizing' : 'chat-composer-resizing'));
      assert.equal(await focusHandle.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'active pointer resize suppresses the focus outline');
      await page.waitForTimeout(180);
      assert(Number(await focusHandle.locator('span').evaluate(el => getComputedStyle(el).opacity)) > 0.9, 'active resize displays the handle line');
      await focusHandle.evaluate(el => el.classList.remove('pi-enh-queue-resizing', 'chat-composer-resizing'));
      const beforeScroll = await page.evaluate(() => {
        const list = document.querySelector('.pi-enh-queue-list');
        if (list) list.scrollTop = list.scrollHeight;
        const f = document.querySelector('.chat-composer-stack-frame'), q = document.querySelector('.pi-enh-queue-list');
        const g = document.querySelector('.chat-composer-goal-host'), c = document.querySelector('.chat-composer-card');
        const fs = getComputedStyle(f), qs = getComputedStyle(q), gs = getComputedStyle(g);
        const fr = f.getBoundingClientRect(), qr = q.getBoundingClientRect(), gr = g.getBoundingClientRect(), cr = c.getBoundingClientRect();
        return { frameBorders: [fs.borderTopWidth, fs.borderRightWidth, fs.borderBottomWidth, fs.borderLeftWidth], frameRadius: fs.borderTopLeftRadius, queueBorder: qs.borderLeftWidth, separator: gs.borderTopWidth, frameLeft: fr.left, frameRight: fr.right, frameBottom: fr.bottom, queueBottom: qr.bottom, goalTop: gr.top, goalBottom: gr.bottom, goalActionRects: Array.from(g.querySelectorAll('button'), button => { const r = button.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }), composerTop: cr.top, scrollTop: q.scrollTop, scrollHeight: q.scrollHeight, clientHeight: q.clientHeight, docWidth: document.documentElement.scrollWidth };
      });
      assert.deepEqual(beforeScroll.frameBorders, ['1px', '1px', '1px', '1px'], 'one outer frame owns every edge');
      assert.notEqual(beforeScroll.frameRadius, '0px');
      assert.equal(beforeScroll.queueBorder, '0px', 'queue list does not add an inner frame');
      assert.equal(beforeScroll.separator, count > 0 ? '1px' : '0px', 'only a queue followed by a goal has a separator');
      assert(beforeScroll.frameLeft >= 0 && beforeScroll.frameRight <= width, 'frame stays within the viewport');
      assert(beforeScroll.goalTop >= beforeScroll.queueBottom, 'goal is below the queue scroller');
      assert(beforeScroll.goalBottom <= beforeScroll.composerTop, 'goal controls stay above the composer');
      assert.equal(beforeScroll.composerTop - beforeScroll.frameBottom, engine === 'codex' ? 0 : 6, 'Codex frame is flush with its composer; Pi spacing is unchanged');
      assert(beforeScroll.goalActionRects.every(rect => rect.left >= beforeScroll.frameLeft && rect.right <= beforeScroll.frameRight && rect.top >= beforeScroll.goalTop && rect.bottom <= beforeScroll.goalBottom), 'goal action buttons remain inside the shared frame');
      assert(beforeScroll.docWidth <= width, 'layout does not create horizontal scrolling');
      assert.equal(await queue.locator('.pi-enh-queue-row').count(), count, 'empty, single and multiple queue states render');
      assert(await page.getByRole('button', { name: '删除目标' }).isVisible(), 'goal action remains visible');
      if (count > 0) {
        const more = queue.locator('.pi-enh-queue-more').last();
        assert(await more.isVisible(), 'queue actions remain visible at the scrolled row');
        const actionReady = await page.waitForFunction(() => {
          const buttons = Array.from(document.querySelectorAll('.pi-enh-queue-more'));
          return buttons.length > 0 && !buttons[buttons.length - 1].disabled;
        }, { timeout: 3000 }).then(() => true).catch(() => false);
        if (!actionReady) {
          console.log('QUEUE_ACTION_DEBUG', JSON.stringify(await page.evaluate(() => ({ requests: window.__QUEUE_FIXTURE_REQUESTS__, state: Array.from(document.querySelectorAll('.pi-enh-queue-more')).map(button => ({ disabled: button.disabled, title: button.title })) }))));
          throw new Error('queue action bridge did not become ready in the isolated fixture');
        }
        await more.click();
        const deleteAction = page.getByRole('menuitem', { name: '关闭排队' });
        await deleteAction.waitFor({ state: 'visible' });
        await deleteAction.click();
        await page.waitForFunction(() => window.__QUEUE_FIXTURE_ACTIONS__?.some(action => action.type === 'delete_queued_message'));
        const actionCount = await page.evaluate(() => window.__QUEUE_FIXTURE_ACTIONS__.length);
        assert.equal(actionCount, 1, 'queue delete action still dispatches once');
      }
      if (count === 12) {
        assert(beforeScroll.scrollHeight > beforeScroll.clientHeight, 'multiple queue rows scroll within their region');
        assert(beforeScroll.scrollTop > 0, 'queue scroller responds to scrolling');
        assert(await goal.isVisible(), 'goal stays visible while queue is scrolled');
      }
      if (process.env.QUEUE_FRAME_SCREENSHOT && engine === 'codex' && width === 390 && count === 12) await page.screenshot({ path: process.env.QUEUE_FRAME_SCREENSHOT });
      console.log(JSON.stringify({ engine, width, count, ...beforeScroll }));
      await page.close();
    }

    const touchContext = await browser.newContext({ viewport: { width: 390, height: 850 }, isMobile: true, hasTouch: true });
    const touchPage = await touchContext.newPage();
    await touchPage.route('**/*', route => route.abort());
    await touchPage.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--border:#666;--bg-panel:#222;--text:#fff;--text-muted:#aaa;--accent:#4af}*{box-sizing:border-box}body{margin:0;background:#111}${styles}</style><div id="root"></div>`);
    await touchPage.evaluate(() => {
      window.__QUEUE_FIXTURE_ACTIONS__ = [];
      window.fetch = async (_url, init) => {
        const command = JSON.parse(init?.body || '{}');
        if (command.type === 'get_queue_actions') return Response.json({ success: true, data: { version: 2, reorder: false, steering: [], followUp: [{ token: 'touch-token', text: '合成排队消息 1', imageCount: 0 }] } });
        return Response.json({ success: true, data: { version: 2 } });
      };
    });
    await touchPage.evaluate(() => { window.__QUEUE_FIXTURE_ENGINE__ = 'codex'; window.__QUEUE_FIXTURE_COUNT__ = 1; });
    await touchPage.addScriptTag({ content: bundle });
    const touchHandle = touchPage.locator('.pi-enh-queue-resizer');
    await touchHandle.waitFor({ state: 'visible' });
    assert.equal(await touchPage.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches), false, 'touch fixture has no mouse hover affordance');
    assert.equal(await touchHandle.locator('.pi-enh-queue-resizer-line').evaluate(el => getComputedStyle(el).opacity), '0', 'touch handle line stays hidden at rest');
    const touchBox = await touchHandle.boundingBox();
    const cdp = await touchContext.newCDPSession(touchPage);
    const touchPoint = { x: touchBox.x + touchBox.width / 2, y: Math.max(1, touchBox.y + touchBox.height / 2), id: 1, radiusX: 1, radiusY: 1, force: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint] });
    await touchPage.waitForFunction(() => document.querySelector('.pi-enh-queue-resizer')?.classList.contains('pi-enh-queue-resizing'));
    await touchPage.waitForTimeout(180);
    const activeTouchStyle = await touchHandle.evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, opacity: getComputedStyle(el.querySelector('.pi-enh-queue-resizer-line')).opacity }));
    assert.equal(activeTouchStyle.outline, 'none', 'touch drag has no focus border');
    assert(Number(activeTouchStyle.opacity) > 0.9, 'touch drag displays the queue handle line');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touchPage.waitForFunction(() => !document.querySelector('.pi-enh-queue-resizer')?.classList.contains('pi-enh-queue-resizing'));
    await cdp.detach();
    await touchContext.close();
    console.log(JSON.stringify({ input: 'touch', width: 390, idleLine: 'hidden', draggingOutline: 'none', draggingLine: 'visible' }));
  } finally { if (browser) await browser.close(); }
})().catch(e => { console.error(e.stack); process.exitCode = 1; });

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createJiti } from 'jiti';
const j = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildTabFaviconSvg, mountTabFavicon } = await j.import('./tab-favicon.ts');

test('idle brand preserves both engines and validates custom colors', () => {
  for (const engine of ['pi', 'codex']) {
    const svg = buildTabFaviconSvg(engine);
    assert.match(svg, new RegExp('data-brand-symbol="' + engine + '"'));
    assert.match(svg, /#FFFFFF/);
  }
  assert.match(buildTabFaviconSvg('codex', undefined, '#ff6600'), /stop-color="#ff6600"/);
  assert.doesNotMatch(buildTabFaviconSvg('pi', undefined, '" onload="bad'), /onload/);
});
test('all five approved ring/dot combinations are independent and static', () => {
 for(const engine of ['pi','codex']) for(const [running,attention,completed,ring,dot] of [
  [1,0,0,'#fff',false],[0,0,1,null,true],[1,0,1,'#fff',true],[0,1,0,'#ff9a49',false],[0,1,1,'#ff9a49',true],
  [1,1,1,'#ff9a49',true]]) {
  const svg=buildTabFaviconSvg(engine,{healthy:true,running,attention,completed},'#336699',0);
  assert.equal(svg,buildTabFaviconSvg(engine,{healthy:true,running,attention,completed},'#336699',500));
  assert.equal(svg.includes('data-status-ring="true"'),!!ring);
  if(ring) assert(svg.includes('stroke="'+ring+'"'));
  assert.equal(svg.includes('data-completed-dot="true"'),dot);
  if(dot) assert.match(svg,/data-completed-dot="true"[^>]*r="11" fill="#fff"/);
  assert.doesNotMatch(svg,/#336699|rotate|opacity=|data-completion-unknown/);
 }
 assert.match(buildTabFaviconSvg('codex',{healthy:false}),/data-brand-status="unknown"/);
 assert.doesNotMatch(buildTabFaviconSvg('pi',{disabled:true,running:1}),/data-brand-status="running"/);
});
class Icon {
  constructor(attrs = {}) { this.attrs = { ...attrs }; this.sizes = { set value(v) { this.owner.attrs.sizes = v; }, owner: this }; this.removed = false; }
  getAttribute(n) { return this.attrs[n] ?? null; } setAttribute(n, v) { this.attrs[n] = v; }
  removeAttribute(n) { delete this.attrs[n]; } remove() { this.removed = true; }
  set href(v) { this.attrs.href = v; } set type(v) { this.attrs.type = v; } set rel(v) { this.attrs.rel = v; }
}
function fixture(icons) {
  let id = 0; const timers = new Map();
  const win = { performance: { now: () => 100 }, setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: n => timers.delete(n) };
  const doc = { head: { querySelectorAll: () => icons, appendChild: n => icons.push(n) }, createElement: () => new Icon() };
  return { doc, win, timers };
}
test('unknown completion state preserves known activity and never claims review is clear', () => {
  const active = buildTabFaviconSvg('pi', { healthy: true, running: 1, attention: 1, completionReviewKnown: false }, '', 500);
  assert.match(active, /data-brand-status="attention"/);
  assert.match(active, /data-completion-status="unknown"/);
  assert.doesNotMatch(active, /data-completion-unknown="true"/);
  assert.doesNotMatch(active, /data-completed-dot="true"/);
  const idle = buildTabFaviconSvg('pi', { healthy: true, completionReviewKnown: false });
  assert.match(idle, /data-brand-status="unknown"/);
  assert.doesNotMatch(idle, /data-completed-dot="true"/);
});
test('the sole native owner updates all icons and restores their exact metadata and timers', () => {
  const originals = [{ href: '/icon.svg', type: 'image/svg+xml', sizes: 'any' }, { href: '/favicon.ico', sizes: '32x32' }];
  const icons = originals.map(attrs => new Icon(attrs)), { doc, win, timers } = fixture(icons);
  const controller = mountTabFavicon('pi', doc, win);
  assert(icons.every(icon => decodeURIComponent(icon.attrs.href).includes('data-brand-status="unknown"')));
  controller.update({ healthy: true, running: 1, attention: 1 });
  assert(icons.every(icon => decodeURIComponent(icon.attrs.href).includes('data-brand-status="attention"')));
  assert.equal(timers.size, 0);
  controller.update({ healthy: false }); assert.equal(timers.size, 0);
  controller.dispose(); controller.dispose(); assert.deepEqual(icons.map(icon => icon.attrs), originals);
  controller.update({ running: 1 }); assert.deepEqual(icons.map(icon => icon.attrs), originals);
});
test('a missing fallback is created and removed on cleanup', () => {
  const icons = [], { doc, win } = fixture(icons); const controller = mountTabFavicon('codex', doc, win);
  assert.equal(icons.length, 1); controller.dispose(); assert(icons[0].removed);
});
test('AppShell supplies the current engine, workspace and selected session', () => {
  const source = fs.readFileSync(new URL('../components/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(source, /useTabFavicon\(executionEngineReady \? activeExecutionEngine : navigationEngine\(initialNavigation\) \?\? activeExecutionEngine, activeCwd, selectedSession\?\.id \?\? null\)/);
});
test('a verified completion remains visible while other sessions are unknown',()=>{
 const svg=buildTabFaviconSvg('codex',{healthy:true,running:1,completionReviewKnown:false,completed:1});
 assert.match(svg,/data-completed-dot="true"/);assert.match(svg,/data-completion-status="unknown"/);
});
test('buildTabFaviconSvg declares explicit intrinsic dimensions for all 7 states', () => {
  assert.match(buildTabFaviconSvg('pi'), /width="200" height="200"/);
  assert.match(buildTabFaviconSvg('pi', { healthy: false }), /width="64" height="64"/);
  for (const status of [
    { healthy: true, running: 1 },
    { healthy: true, attention: 1 },
    { healthy: true, completed: 1 },
    { healthy: true, running: 1, completed: 1 },
    { healthy: true, attention: 1, completed: 1 },
  ]) {
    assert.match(buildTabFaviconSvg('pi', status), /width="64" height="64"/);
  }
});
test('mountTabFavicon sets type and sizes before href and reconciles head mutations', () => {
  const order = [];
  class OrderedIcon extends Icon {
    set href(v) { order.push('href'); super.href = v; }
    set type(v) { order.push('type'); super.type = v; }
  }
  const icons = [new OrderedIcon({ href: '/favicon.ico', type: 'image/x-icon', sizes: '16x16' })];
  const listeners = [];
  const OrigMutationObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = class {
    constructor(cb) { this.cb = cb; listeners.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  try {
    const doc = {
      head: { nodeType: 1, querySelectorAll: () => icons, appendChild: n => icons.push(n) },
      createElement: () => new OrderedIcon(),
    };
    const win = { performance: { now: () => 100 } };
    const controller = mountTabFavicon('pi', doc, win);
    assert.deepEqual(order.slice(0, 2), ['type', 'href']);
    controller.update({ healthy: true, running: 1 });
    // Simulate Next.js metadata inserting a late <link rel="icon"> and resetting the first link.
    const lateIcon = new OrderedIcon({ href: '/icon.svg', type: 'image/svg+xml', sizes: 'any' });
    icons.push(lateIcon);
    icons[0].attrs.href = '/favicon.ico';
    listeners[0].cb();
    assert(decodeURIComponent(lateIcon.attrs.href).includes('data-brand-status="running"'));
    assert(decodeURIComponent(icons[0].attrs.href).includes('data-brand-status="running"'));
    controller.dispose();
    assert.equal(listeners[0].disconnected, true);
    assert.equal(lateIcon.attrs.href, '/icon.svg');
    assert.equal(icons[0].attrs.href, '/favicon.ico');
  } finally {
    globalThis.MutationObserver = OrigMutationObserver;
  }
});
test('mountTabFavicon rasterizes PNG fallback on Safari WebKit while preserving SVG fallback', () => {
  const icons = [new Icon({ href: '/icon.svg', type: 'image/svg+xml', sizes: 'any' })];
  let createdCanvas = false;
  let loadedImg = null;
  const doc = {
    head: { querySelectorAll: () => icons, appendChild: n => icons.push(n) },
    createElement: (tag) => {
      if (tag === 'canvas') {
        createdCanvas = true;
        return {
          width: 0,
          height: 0,
          getContext: () => ({ clearRect() {}, drawImage() {} }),
          toDataURL: () => 'data:image/png;base64,QUJD',
        };
      }
      return new Icon();
    },
  };
  class FakeImage {
    set src(v) { this._src = v; loadedImg = this; }
    get src() { return this._src; }
  }
  const win = {
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' },
    Image: FakeImage,
  };
  const controller = mountTabFavicon('pi', doc, win);
  controller.update({ healthy: true, completed: 1 });
  assert.ok(loadedImg, 'Safari path schedules SVG rasterization');
  loadedImg.onload();
  assert.ok(createdCanvas);
  assert.equal(icons[0].attrs.type, 'image/png');
  assert.equal(icons[0].attrs.sizes, '64x64');
  assert.equal(icons[0].attrs.href, 'data:image/png;base64,QUJD');
  controller.dispose();
});

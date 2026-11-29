'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const repoRoot = path.resolve(__dirname, '../..');
const manifestPath = path.join(repoRoot, 'enhancements/modules/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

function makeElement(tagName = 'div') {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const classSet = new Set();
  const el = {
    tagName: String(tagName).toUpperCase(),
    nodeType: 1,
    style: {},
    dataset: {},
    children,
    childNodes: children,
    parentNode: null,
    parentElement: null,
    isConnected: true,
    innerHTML: '',
    textContent: '',
    id: '',
    set className(v) {
      classSet.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
    },
    get className() {
      return [...classSet].join(' ');
    },
    classList: {
      add: (...cls) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : (f ? classSet.add(c) : classSet.delete(c))),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      child.parentNode = el;
      child.parentElement = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    remove() {
      this.removed = true;
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
        this.parentNode.removeChild(this);
      }
    },
    contains(target) {
      if (target === el) return true;
      return children.some((c) => c === target || (typeof c.contains === 'function' && c.contains(target)));
    },
    closest() { return null; },
    matches() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 30, right: 100, bottom: 30 }; },
  };
  return el;
}

function createCoreRuntimeHarness() {
  const appendedScripts = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const activeTimers = new Map();
  const activeIdleCallbacks = new Map();
  const observers = [];
  let nextTimerId = 1;
  let nextIdleId = 1;

  const headEl = makeElement('head');
  const bodyEl = makeElement('body');
  const docEl = makeElement('html');
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

  headEl.appendChild = function (node) {
    if (node && node.tagName === 'SCRIPT') appendedScripts.push(node);
    return makeElement.prototype ? node : node;
  };

  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
    clear: () => storage.clear(),
    key: (i) => [...storage.keys()][i] ?? null,
    get length() { return storage.size; },
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.connected = false;
      observers.push(this);
    }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
    takeRecords() { return []; }
  }

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const document = {
    readyState: 'complete',
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    activeElement: bodyEl,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag) => makeElement(tag),
    createTextNode: (t) => ({ nodeType: 3, nodeValue: String(t) }),
    getElementById: (id) => {
      const stack = [docEl];
      while (stack.length) {
        const cur = stack.pop();
        if (cur.id === id) return cur;
        for (const c of cur.children || []) stack.push(c);
      }
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const renderers = new Map();
  const tabActions = new Map();

  const ctx = {
    console,
    Math,
    Date,
    JSON,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Promise,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    performance: { now: () => Date.now() },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', clipboard: { writeText: async () => {} } },
    location: { href: 'http://127.0.0.1:30141/?session=test-s1', pathname: '/', search: '?session=test-s1', hostname: '127.0.0.1', origin: 'http://127.0.0.1:30141' },
    history: { pushState() {}, replaceState() {} },
    localStorage,
    sessionStorage: localStorage,
    document,
    MutationObserver: FakeMutationObserver,
    CustomEvent: FakeCustomEvent,
    Event: FakeCustomEvent,
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: () => ({ position: 'static', display: 'block', visibility: 'visible', zIndex: 'auto' }),
    fetch: async () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({}), text: async () => '{}' }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    requestIdleCallback(cb) {
      const id = nextIdleId++;
      activeIdleCallbacks.set(id, cb);
      return id;
    },
    cancelIdleCallback(id) { activeIdleCallbacks.delete(id); },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      activeTimers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) { activeTimers.delete(id); },
    setInterval(fn, delay) {
      const id = nextTimerId++;
      activeTimers.set(id, { fn, delay, interval: true });
      return id;
    },
    clearInterval(id) { activeTimers.delete(id); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
    getSelection: () => ({ toString: () => '' }),
    __PI_ENH_NATIVE_STATE_API__: true,
    __PI_ENH_DURABLE_STATE_ENABLED__: true,
    __PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__: true,
    __PI_WEB_SETTINGS_NATIVE__: {
      registerRenderer(sectionId, mountFn) {
        renderers.set(sectionId, mountFn);
        return () => renderers.delete(sectionId);
      },
      registerTabAction(sectionId, handler) {
        tabActions.set(sectionId, handler);
        return () => tabActions.delete(sectionId);
      },
    },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;

  return {
    ctx,
    appendedScripts,
    activeTimers,
    activeIdleCallbacks,
    observers,
    renderers,
    tabActions,
    docListeners,
    winListeners,
    runIdleCallbacks() {
      for (const [id, cb] of [...activeIdleCallbacks.entries()]) {
        activeIdleCallbacks.delete(id);
        cb({ didTimeout: false, timeRemaining: () => 50 });
      }
    },
  };
}

test('manifest registers lightweight Core runtimeAsset (<= 160 KB gzip) and SRI-verified lazy chunks', () => {
  assert.match(manifest.runtimeAsset.path, /^\/pi-web-assets\/enhancements-[a-f0-9]{16}\.js$/);
  const coreBuf = fs.readFileSync(path.join(repoRoot, 'public', manifest.runtimeAsset.path.slice(1)));
  const coreGzip = zlib.gzipSync(coreBuf).length;
  assert.ok(coreGzip <= 160000, `Expected Core gzip <= 160000 B, got ${coreGzip} B`);
  assert.equal(coreBuf.length, manifest.runtimeAsset.bytes);
  assert.equal(crypto.createHash('sha256').update(coreBuf).digest('hex'), manifest.runtimeAsset.sha256);

  for (const chunkName of ['settings-panel', 'secondary-ui']) {
    const entry = manifest.chunks?.[chunkName];
    assert.ok(entry, `Missing chunk manifest entry: ${chunkName}`);
    assert.match(entry.path, new RegExp(`^/pi-web-assets/enh-chunk-${chunkName}-[a-f0-9]{16}\\.js$`));
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    assert.match(entry.integrity, /^sha256-[A-Za-z0-9+/=]+$/);
    const chunkBuf = fs.readFileSync(path.join(repoRoot, 'public', entry.path.slice(1)));
    const actualDigest = crypto.createHash('sha256').update(chunkBuf).digest();
    assert.equal(chunkBuf.length, entry.bytes);
    assert.equal(actualDigest.toString('hex'), entry.sha256);
    assert.equal(`sha256-${actualDigest.toString('base64')}`, entry.integrity);
  }
});

test('Core boots without loading settings-panel or secondary-ui; settings opens load settings-panel with SRI, retry on failure, and clean disposal removes chunk resources', async () => {
  const h = createCoreRuntimeHarness();
  const coreCode = fs.readFileSync(path.join(repoRoot, 'public', manifest.runtimeAsset.path.slice(1)), 'utf8');
  vm.runInNewContext(coreCode, h.ctx);

  assert.equal(h.ctx.__PI_WEB_ENHANCEMENTS_LOADED__, true);
  // Startup must NOT eagerly fetch either chunk.
  assert.equal(h.appendedScripts.length, 0, "Unexpected eager scripts: " + JSON.stringify(h.appendedScripts.map(x => x.src)));
  assert.equal(Boolean(h.ctx.__PI_ENH_CHUNKS__?.['settings-panel']), false);
  assert.equal(Boolean(h.ctx.__PI_ENH_CHUNKS__?.['secondary-ui']), false);
  // Even native settings readiness signal must NOT load settings-panel eagerly.
  h.ctx.dispatchEvent(new h.ctx.CustomEvent('pi-web:settings-native-ready'));
  assert.equal(h.appendedScripts.length, 0);
  assert.equal(typeof h.renderers.get('enhancements'), 'function');

  // Verify __PI_ENH_LOAD_CHUNK__ retries automatically after a transient error without getting stuck pending.
  const loadPromise = h.ctx.__PI_ENH_LOAD_CHUNK__('settings-panel', { retries: 1, retryDelayMs: 0 });
  assert.equal(h.appendedScripts.length, 1);
  const firstReq = h.appendedScripts[0];
  assert.equal(firstReq.crossOrigin, 'anonymous');
  assert.equal(firstReq.integrity, manifest.chunks['settings-panel'].integrity);
  assert.equal(firstReq.src, manifest.chunks['settings-panel'].path);
  firstReq.onerror();

  // Flush microtasks & scheduled retry timer (min delay 50ms)
  await new Promise((r) => setTimeout(r, 0));
  for (const [id, item] of [...h.activeTimers.entries()]) {
    if (item.delay <= 100) {
      h.activeTimers.delete(id);
      item.fn();
    }
  }
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.appendedScripts.length, 2);
  const retryReq = h.appendedScripts[1];
  assert.equal(retryReq.integrity, manifest.chunks['settings-panel'].integrity);
  const spCode = fs.readFileSync(path.join(repoRoot, 'public', manifest.chunks['settings-panel'].path.slice(1)), 'utf8');
  vm.runInNewContext(spCode, h.ctx);
  retryReq.onload();
  await loadPromise;
  assert.equal(h.ctx.__PI_ENH_CHUNKS__['settings-panel'], true);

  // Mount enhancements settings tab using the lazy-loaded chunk renderer
  const host = makeElement('div');
  const unmount = h.renderers.get('enhancements')(host, { section: 'enhancements' });
  assert.ok(host.innerHTML.length > 0 || host.children.length > 0);
  if (typeof unmount === 'function') unmount();

  // Trigger secondary-ui via requestIdleCallback and execute the real chunk
  h.runIdleCallbacks();
  assert.equal(h.appendedScripts.length, 3);
  const suReq = h.appendedScripts[2];
  assert.equal(suReq.crossOrigin, 'anonymous');
  assert.equal(suReq.integrity, manifest.chunks['secondary-ui'].integrity);
  const suCode = fs.readFileSync(path.join(repoRoot, 'public', manifest.chunks['secondary-ui'].path.slice(1)), 'utf8');
  vm.runInNewContext(suCode, h.ctx);
  suReq.onload();
  assert.equal(h.ctx.__PI_ENH_CHUNKS__['secondary-ui'], true);

  // Cleanup must dispose observers, timers, bridge, and chunk registrations cleanly
  const getActiveCleanupsCount = h.ctx.__PI_ENH_ACTIVE_CLEANUPS_COUNT__;
  assert.ok(getActiveCleanupsCount() > 0);
  h.ctx.__PI_WEB_ENHANCEMENTS_CLEANUP__();
  assert.equal(h.ctx.__PI_WEB_ENHANCEMENTS_LOADED__, undefined);
  assert.equal(h.ctx.__PI_ENH_CORE_BRIDGE__, undefined);
  assert.equal(h.ctx.__PI_ENH_CHUNKS__, undefined);
  assert.equal(getActiveCleanupsCount(), 0);
  assert.equal(h.observers.every((o) => !o.connected), true);
});

test('Core rejects chunk manifest entries missing valid SHA-256 SRI before creating script tags', async () => {
  const h = createCoreRuntimeHarness();
  const coreCode = fs.readFileSync(path.join(repoRoot, 'public', manifest.runtimeAsset.path.slice(1)), 'utf8');
  vm.runInNewContext(coreCode, h.ctx);
  h.ctx.__PI_ENH_CHUNK_MANIFEST__['settings-panel'] = {
    path: '/pi-web-assets/tampered.js',
    sha256: 'not-a-valid-hash',
    integrity: 'md5-invalid',
  };
  await assert.rejects(
    () => h.ctx.__PI_ENH_LOAD_CHUNK__('settings-panel', { retries: 0 }),
    /完整性校验/,
  );
  assert.equal(h.appendedScripts.length, 0);
});

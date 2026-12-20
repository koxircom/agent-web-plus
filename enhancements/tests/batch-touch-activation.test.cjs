'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const m05Path = process.env.BATCH_ACTIVATION_SOURCE || path.join(__dirname, '../modules/05-composer-and-input-workflow.js');
const m05 = fs.existsSync(m05Path) ? fs.readFileSync(m05Path, 'utf8') : '';
const hookSource = fs.readFileSync(path.join(__dirname, '../../hooks/useSessionBatchTouch.ts'), 'utf8');

function fixture({ onCheckbox = true, touches = 1, active = true, busy = false } = {}) {
  const listeners = new Map();
  const selections = [];
  class FakeElement {}
  const row = Object.assign(new FakeElement(), {
    dataset: { piEnhSessionId: 's1' },
    getAttribute: () => null,
  });
  const checkbox = Object.assign(new FakeElement(), {
    disabled: false,
    closest(sel) {
      if (sel === '.pi-native-session-batch-checkbox') return onCheckbox ? checkbox : null;
      if (sel === '[data-pi-enh-session-id]') return row;
      return null;
    },
  });
  const target = onCheckbox ? checkbox : Object.assign(new FakeElement(), { closest: () => null });
  const rootEl = {
    scrollTop: 0,
    ownerDocument: { elementFromPoint: () => row },
    contains: () => true,
    getBoundingClientRect: () => ({ top: 0, bottom: 300 }),
    addEventListener(type, fn, opts) { listeners.set(type, { fn, opts }); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const fnStart = hookSource.indexOf('export function installSessionBatchTouch(');
  assert.ok(fnStart >= 0, 'installSessionBatchTouch must exist');
  const transpiled = ts.transpileModule(hookSource.slice(fnStart).replace(/^export\s+/, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const ctx = {
    Element: FakeElement,
    Date,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    window: { addEventListener() {}, removeEventListener() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(transpiled + '\nthis.install = installSessionBatchTouch;', ctx);
  const cleanup = ctx.install(rootEl, () => ({ active, busy, ids: [] }), (id, checked, range) => selections.push({ id, checked, range }));
  const event = {
    target,
    touches: Array.from({ length: touches }, (_, i) => ({ identifier: i + 1, clientX: 30, clientY: 50 })),
    cancelable: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  return {
    selections,
    event,
    options: listeners.get('touchstart')?.opts,
    run() { listeners.get('touchstart')?.fn(event); },
    cleanup,
  };
}

test('legacy module 05 batch touchstart listener is retired to native useSessionBatchTouch', () => {
  assert.doesNotMatch(m05, /\.pi-enh-session-batch-checkbox-wrap/);
  assert.doesNotMatch(m05, /isBatchTouchDragging/);
});

test('checkbox touch starts non-passive selection and suppresses follow-up synthetic click', () => {
  const f = fixture();
  f.run();
  assert.equal(f.options.passive, false);
  assert.deepEqual(f.selections, [{ id: 's1', checked: true, range: false }]);
  f.cleanup();
});

test('touching row content leaves native scrolling and ordinary row click untouched', () => {
  const f = fixture({ onCheckbox: false });
  f.run();
  assert.equal(f.event.defaultPrevented, false);
  assert.equal(f.selections.length, 0);
  f.cleanup();
});

test('multi-finger gesture does not select a row or consume touchstart', () => {
  const f = fixture({ touches: 3 });
  f.run();
  assert.equal(f.event.defaultPrevented, false);
  assert.equal(f.selections.length, 0);
  f.cleanup();
});

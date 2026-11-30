'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../modules/06-chat-view-and-tool-cards.js'), 'utf8');
const markdownBody = fs.readFileSync(path.join(__dirname, '../../components/MarkdownBody.tsx'), 'utf8');
const markdownRenderer = fs.readFileSync(path.join(__dirname, '../../components/MarkdownRenderer.tsx'), 'utf8');

const clickStart = source.indexOf('  function onLocalPathClick(');
const clickEnd = source.indexOf('\n  addManagedListener(document, "click", onLocalPathClick);', clickStart);
const openStart = source.indexOf('  function openFileInRightViewer(');
const openEnd = source.indexOf('\n  window.__PI_ENH_OPEN_FILE_IN_RIGHT_VIEWER__', openStart);
assert.ok(clickStart >= 0 && clickEnd > clickStart, 'onLocalPathClick must exist in module 06');
assert.ok(openStart >= 0 && openEnd > openStart, 'openFileInRightViewer must exist in module 06');

function fixture({ isPathBtn = false, nativeOwned = false, act = 'view', rawPath = '/workspace/验收.xlsx' } = {}) {
  const opened = [];
  const copied = [];
  const btn = {
    classList: { contains: () => false },
    getAttribute: (n) => (n === 'data-act' ? act : null),
    closest: (sel) => {
      if (sel.includes('data-pi-native-local-path-owner')) return nativeOwned ? {} : null;
      if (sel === '.pi-enh-path-actions') return { getAttribute: (n) => (n === 'data-path' ? rawPath : null) };
      return null;
    },
  };
  const ctx = {
    decodeURIComponent,
    encodeURIComponent,
    window: {
      __PI_WEB_NATIVE_PANELS__: {
        authorizeFileAction: () => true,
        openFile: (filePath, fileName, opts) => { opened.push({ filePath, fileName, opts }); return true; },
      },
    },
    copyText: (p) => copied.push(p),
    flashPathBtn() {},
    showToast() {},
    triggerSilentProtocol() {},
    fetch: async () => ({ ok: true }),
  };
  vm.createContext(ctx);
  vm.runInContext(
    source.slice(openStart, openEnd) + '\n' + source.slice(clickStart, clickEnd) + '\nthis.onClick = onLocalPathClick; this.openViewer = openFileInRightViewer;',
    ctx,
  );
  const event = {
    target: { closest: (sel) => (isPathBtn && sel === '.pi-enh-path-btn' ? btn : null) },
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  return { opened, copied, event, run: () => ctx.onClick(event), openViewer: ctx.openViewer };
}

test('legacy global anchor hijacker is retired and MarkdownBody owns ordinary native file links', () => {
  assert.doesNotMatch(source, /function\s+onLegacyFileLinkClick\s*\(/);
  assert.match(markdownBody + '\n' + markdownRenderer, /resolveLocalFileLink\(href, cwd\)/);
  const f = fixture({ isPathBtn: false });
  f.run();
  assert.equal(f.opened.length, 0);
  assert.ok(!f.event.prevented);
});

test('local path click yields native-owned controls and opens explicit compatibility buttons once', () => {
  const nativeBtn = fixture({ isPathBtn: true, nativeOwned: true });
  nativeBtn.run();
  assert.equal(nativeBtn.opened.length, 0);
  assert.ok(!nativeBtn.event.prevented);

  const compat = fixture({ isPathBtn: true, rawPath: 'file:///workspace/%E9%AA%8C%E6%94%B6.xlsx' });
  compat.run();
  assert.equal(compat.event.prevented, true);
  assert.equal(compat.opened.length, 1);
  assert.equal(compat.opened[0].filePath, '/workspace/验收.xlsx');

  const raw = fixture();
  raw.openViewer('/workspace/report%20.xlsx');
  assert.equal(raw.opened[0].filePath, '/workspace/report%20.xlsx');
});

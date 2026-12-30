'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bundlePath = path.join(__dirname, '..', '..', 'public', 'agent-web-enhancements.js');
const touchHookPath = path.join(__dirname, '..', '..', 'hooks', 'useSessionBatchTouch.ts');
const rowMenuPath = path.join(__dirname, '..', '..', 'components', 'SessionRowMenu.tsx');

test('public bundle compiles cleanly and retires legacy DOM batch menu/swipe globals', () => {
  const code = fs.readFileSync(bundlePath, 'utf8');
  assert.doesNotMatch(code, /\bisBatchTouchDragging\b/);
  assert.doesNotMatch(code, /\bhandleBatchTouchAutoScroll\b/);
  assert.doesNotMatch(code, /接力提示词仅支持单个会话|从磁盘重载仅支持单个会话/);
  new vm.Script(code, { filename: 'agent-web-enhancements.js' });
});

test('native React hooks and SessionRowMenu own batch touch swipe selection and batch actions', () => {
  const touchHook = fs.readFileSync(touchHookPath, 'utf8');
  const rowMenu = fs.readFileSync(rowMenuPath, 'utf8');
  assert.match(touchHook, /export function installSessionBatchTouch\(/);
  assert.match(touchHook, /\.pi-native-session-batch-checkbox/);
  assert.match(touchHook, /el\.scrollTop \+= delta/);
  assert.match(rowMenu, /批量操作 · 所选/);
  assert.match(rowMenu, /EXECUTE_BATCH_DELETE_SESSIONS/);
});

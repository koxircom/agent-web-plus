'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const module04 = fs.readFileSync(path.join(__dirname, '../modules/04-sidebar-and-session-management.js'), 'utf8');
const rowMenu = fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');

test('legacy agent relay prompt helper and DOM context menu handler are retired from module 04', () => {
  assert.doesNotMatch(module04, /function\s+buildAgentRelayPrompt\s*\(/);
  assert.doesNotMatch(module04, /pi-web:session-row-contextmenu/);
  assert.doesNotMatch(module04, /action === "copy-prompt"/);
});

test('native SessionRowMenu omits retired relay prompt item and retains approved session link sharing', () => {
  assert.doesNotMatch(rowMenu, /copy-prompt|复制 Agent 接力提示词/);
  assert.match(rowMenu, /复制会话链接/);
});

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rowMenu = fs.readFileSync(path.join(__dirname, '../../components/SessionRowMenu.tsx'), 'utf8');

test('legacy enhancement modules are retired and no legacy relay handler exists', () => {
  { const p = path.join(__dirname, '../modules/04-sidebar-and-session-management.js'); const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''; assert.ok(!body || (/^\/\/.*retired/i.test(body) && body.split(/\r?\n/).length <= 1), 'legacy module must be absent or a 1-line retired stub'); }
});

test('native SessionRowMenu omits retired relay prompt item and retains approved session link sharing', () => {
  assert.doesNotMatch(rowMenu, /copy-prompt|复制 Agent 接力提示词/);
  assert.match(rowMenu, /复制会话链接/);
});

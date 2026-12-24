'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');

test('legacy enhancement runtime is retired and native React owns accessible batch checkboxes', () => {
  { const p = path.join(__dirname, '../modules/05-composer-and-input-workflow.js'); const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''; assert.ok(!body || (/^\/\/.*retired/i.test(body) && body.split(/\r?\n/).length <= 1), 'legacy module must be absent or a 1-line retired stub'); }
  assert.match(sidebar, /className="pi-native-session-batch-checkbox"/);
  assert.match(sidebar, /aria-label=\{`选择会话 \$\{title\}`\}/);
  assert.match(sidebar, /checked=\{batch\.ids\.includes\(session\.id\)\}/);
  assert.match(sidebar, /disabled=\{batch\.busy\}/);
  assert.match(sidebar, /event\.key === " "/);
});

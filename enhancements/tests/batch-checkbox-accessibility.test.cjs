'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');

test('legacy enhancement runtime is retired and native React owns accessible batch checkboxes', () => {
  assert.equal(fs.existsSync(path.join(__dirname, '../modules/05-composer-and-input-workflow.js')), false);
  assert.match(sidebar, /className="pi-native-session-batch-checkbox"/);
  assert.match(sidebar, /aria-label=\{`选择会话 \$\{title\}`\}/);
  assert.match(sidebar, /checked=\{batch\.ids\.includes\(session\.id\)\}/);
  assert.match(sidebar, /disabled=\{batch\.busy\}/);
  assert.match(sidebar, /event\.key === " "/);
});

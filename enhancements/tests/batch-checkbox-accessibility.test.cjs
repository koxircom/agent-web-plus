'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const module05 = fs.readFileSync(path.join(__dirname, '../modules/05-composer-and-input-workflow.js'), 'utf8');
const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');

test('legacy DOM checkbox creator is retired and native React owns accessible batch checkboxes', () => {
  assert.doesNotMatch(module05, /function\s+ensureBatchCheckboxOnRow\s*\(/);
  assert.doesNotMatch(module05, /function\s+updateSingleBatchRow\s*\(/);
  assert.match(sidebar, /className="pi-native-session-batch-checkbox"/);
  assert.match(sidebar, /aria-label=\{`选择会话 \$\{title\}`\}/);
  assert.match(sidebar, /checked=\{batch\.ids\.includes\(session\.id\)\}/);
  assert.match(sidebar, /disabled=\{batch\.busy\}/);
  assert.match(sidebar, /event\.key === " "/);
});

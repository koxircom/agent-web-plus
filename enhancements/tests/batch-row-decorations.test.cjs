'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(process.env.BATCH_DECORATION_SOURCE || path.join(__dirname, '../../lib/enhancements-runtime/registry-and-sidebar.ts'), 'utf8');
const native = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');
const modelLabel = fs.readFileSync(path.join(__dirname, '../../components/SessionModelLabel.tsx'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../../app/enhancements.css'), 'utf8');

test('legacy DOM model-label renderer is retired and native SessionModelLabel owns model/thinking metadata', () => {
  assert.equal(/function\s+(?:renderSessionModelLabel|syncSessionModelLabels|removeSessionModelLabels)\b/.test(source), false);
  assert.match(source, /const sessionModelStore = createSessionModelStore\(/);
  assert.match(modelLabel, /data-pi-native-session-model="true"/);
  assert.match(modelLabel, /\{metadata\.modelId\} · \{thinkingLevel\}/);
});

test('batch mode retains native model metadata while inline rename branch replaces row view cleanly', () => {
  const normalViewStart = native.indexOf('/* ── Normal view ── */');
  assert.ok(normalViewStart >= 0, 'SessionSidebar normal view branch must exist');
  const normalView = native.slice(normalViewStart, normalViewStart + 9000);
  assert.match(normalView, /batch\.active && !session\.submissionPending && <input type="checkbox" className="pi-native-session-batch-checkbox"/);
  assert.match(normalView, /<SessionModelLabel sessionId=\{session\.id\} \/>/);
});

test('React owns native tags and addons in batch mode; no legacy input-based node deletion survives', () => {
  assert.equal(/function (?:syncSessionTagsRow|removeSessionTagsRowAll|syncSessionOdooAddonsRow|removeSessionOdooAddonsAll)\b/.test(source), false);
  assert.match(native, /className="pi-enh-session-tags-row"/);
  assert.match(native, /className="pi-enh-session-odoo-addons"/);
  assert.match(native, /type="checkbox"/);
  assert.equal(/\.pi-enh-session-row-host > input\s*\{/.test(styles), false, 'rename width/flex rules must never stretch batch checkboxes');
  assert.match(styles, /\.pi-enh-session-row-host > input:not\(\[type="checkbox"\]\)/);
});

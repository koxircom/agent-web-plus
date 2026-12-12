'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const module02 = fs.readFileSync(path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'), 'utf8');
const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');

test('legacy syncSessionOdooAddonsLayout is retired and native SessionSidebar owns empty state and Odoo addons', () => {
  assert.doesNotMatch(module02, /function\s+syncSessionOdooAddonsLayout\s*\(/);
  assert.doesNotMatch(module02, /function\s+syncSessionOdooAddonsRow\s*\(/);
  assert.doesNotMatch(module02, /function\s+removeSessionOdooAddonsAll\s*\(/);
  assert.match(sidebar, /data-pi-native-session-odoo-addons="true"/);
});

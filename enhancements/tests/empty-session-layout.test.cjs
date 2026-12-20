'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sidebar = fs.readFileSync(path.join(__dirname, '../../components/SessionSidebar.tsx'), 'utf8');

test('legacy enhancement module is retired and native SessionSidebar owns empty state and Odoo addons', () => {
  { const p = path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js'); const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''; assert.ok(!body || (/^\/\/.*retired/i.test(body) && body.split(/\r?\n/).length <= 1), 'legacy module must be absent or a 1-line retired stub'); }
  assert.match(sidebar, /data-pi-native-session-odoo-addons="true"/);
});

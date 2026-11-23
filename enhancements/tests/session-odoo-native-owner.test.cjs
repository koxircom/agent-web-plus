'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const module02Path = path.join(__dirname, '../modules/02-plugin-registry-and-settings-schema.js');
const module06Path = path.join(__dirname, '../modules/06-chat-view-and-tool-cards.js');
const module07Path = path.join(__dirname, '../modules/07-kernel-scheduler-and-observers.js');
const nativeCssPath = path.join(__dirname, '../../app/enhancements.css');
const sidebarPath = path.join(__dirname, '../../components/SessionSidebar.tsx');
const bridgePath = path.join(__dirname, '../../lib/enhancement-sidebar-bridge.ts');

const module02Content = fs.readFileSync(module02Path, 'utf8');
const module06Content = fs.readFileSync(module06Path, 'utf8');
const module07Content = fs.readFileSync(module07Path, 'utf8');
const nativeCssContent = fs.readFileSync(nativeCssPath, 'utf8');
const globalsCssContent = fs.readFileSync(path.join(__dirname, '../../app/globals.css'), 'utf8');
const sidebarContent = fs.readFileSync(sidebarPath, 'utf8');
const bridgeContent = fs.readFileSync(bridgePath, 'utf8');

test('module 02 retires all Odoo DOM rendering, fiber inspection and layout rewriting', () => {
  // DOM manipulation & fiber probing must be completely removed
  assert.doesNotMatch(module02Content, /function\s+syncSessionOdooAddonsRow\b/);
  assert.doesNotMatch(module02Content, /function\s+syncSessionOdooAddonsLayout\b/);
  assert.doesNotMatch(module02Content, /function\s+syncSessionOdooAddonsHeight\b/);
  assert.doesNotMatch(module02Content, /function\s+removeSessionOdooAddonsAll\b/);
  assert.doesNotMatch(module02Content, /function\s+ensureOdooAddonsLayoutStyle\b/);
  assert.doesNotMatch(module02Content, /__reactFiber/);
  assert.doesNotMatch(module02Content, /__reactProps/);
  assert.doesNotMatch(module02Content, /window\.__PI_ENH_SYNC_SESSION_ODOO_ADDONS__\s*=/);
});

test('native tags retire DOM rendering, instant coordinate offsets and observer repair', () => {
  for (const name of ['syncSessionTagsRow', 'removeSessionTagsRowAll', 'applyInstantVirtualListLayout']) {
    assert.equal(new RegExp('\\b' + name + '\\b').test(module02Content), false, name);
  }
  assert.match(module02Content, /function syncSessionTags\(\)\s*\{\s*requestSessionListRefresh\(false, true\);\s*\}/);
  assert.match(module02Content, /window\.__PI_ENH_GET_SESSION_TAGS__\s*=\s*getSessionTags;/);
  assert.equal(/hasSessionTagContentChange|\bsyncSessionTags\s*\(/.test(module07Content), false);
  assert.equal(/fn:\s*syncSessionTags/.test(module06Content), false);
});

test('disabled tag presentation leaves the durable mapping reader intact', () => {
  const source = module02Content.match(/function getSessionTags\([^)]*\)\s*\{[\s\S]*?\n  \}/)?.[0];
  assert.ok(source);
  let enabled = true;
  const sandbox = { isPluginEnabled: () => enabled, readSessionTagsDefinitions: () => [{ id: 'one', name: 'native tag' }], getSessionTagIds: () => ['one'] };
  vm.runInNewContext(source + '\nthis.getTags = getSessionTags;', sandbox);
  assert.equal(sandbox.getTags('session').length, 1);
  enabled = false;
  assert.equal(sandbox.getTags('session').length, 0);
  assert.deepEqual(sandbox.getSessionTagIds(), ['one']);
});

test('module 07 removes syncSessionOdooAddons from sidebar rows sync loop', () => {
  assert.doesNotMatch(module07Content, /\bsyncSessionOdooAddons\s*\(/);
});

test('module 02 retains data-only manifest, extra height calculator and native bridge notification', () => {
  assert.match(module02Content, /function\s+getSessionOdooAddonsExtraHeight\b/);
  assert.match(module02Content, /function\s+getSessionOdooAddons\b/);
  assert.match(module02Content, /function\s+refreshSessionOdooAddonsManifest\b/);
  assert.match(module02Content, /window\.__PI_ENH_GET_SESSION_ODOO_ADDONS__\s*=\s*getSessionOdooAddons/);
  assert.match(module02Content, /window\.__PI_ENH_REFRESH_SESSION_ODOO_ADDONS_MANIFEST__\s*=\s*refreshSessionOdooAddonsManifest/);
  assert.match(module02Content, /window\.__PI_ENH_CANCEL_SESSION_ODOO_ADDONS_REFRESH__\s*=\s*cancelSessionOdooAddonsRefresh/);

  // Manifest refresh notifies native bridge on contentChanged or versionChanged
  assert.match(module02Content, /if\s*\(\s*(?:contentChanged\s*\|\|\s*versionChanged|versionChanged\s*\|\|\s*contentChanged)\s*\)\s*\{\s*try\s*\{\s*window\.__PI_ENH_RERENDER_SESSIONS__\?\.?\(\);/);
});

test('the existing native shared sheet solely owns Odoo styles without visibility or row overrides', () => {
  for (const selector of ['.pi-enh-session-odoo-addons {', '.pi-enh-odoo-addon-row {', '.pi-enh-odoo-addon-pill {']) {
    assert.equal(nativeCssContent.split(selector).length - 1, 1);
    assert.equal(globalsCssContent.includes(selector), false);
  }
  assert.match(nativeCssContent, /\.pi-enh-odoo-addon-pill\.is-latest\b/);
  assert.match(nativeCssContent, /\.pi-enh-odoo-addon-pill\.is-compat\b/);
  assert.match(nativeCssContent, /\.pi-enh-odoo-addon-pill\.is-warning\b/);
  assert.doesNotMatch(nativeCssContent, /\.pi-enh-session-row-host\[data-pi-enh-has-odoo-addons="true"\]\s*\{/);
  assert.doesNotMatch(nativeCssContent, /:has\(input:not\(\[type="checkbox"\]\)\)\) \.pi-enh-session-odoo-addons/);
});

test('SessionSidebar.tsx and bridge preserve native JSX ownership, aria labels and status tones', () => {
  assert.match(sidebarContent, /data-pi-native-session-odoo-addons="true"/);
  assert.match(sidebarContent, /className="pi-enh-session-odoo-addons"/);
  assert.match(sidebarContent, /is-latest/);
  assert.match(sidebarContent, /is-compat/);
  assert.match(sidebarContent, /is-warning/);
  assert.match(bridgeContent, /export interface EnhancementSessionOdooAddon/);
  assert.match(bridgeContent, /tone\?:/);
});

test('derived tone preserves latest precedence and the existing serializable data contract', () => {
  const names = ['isLatestSessionForOdooAddon', 'isConfirmedOdooAddonStatus', 'normalizeSessionOdooAddonItems'];
  const slices = names.map(name => {
    const match = module02Content.match(new RegExp('function ' + name + '\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}'));
    assert.ok(match, name);
    return match[0];
  });
  const sandbox = { window: {} };
  vm.runInNewContext(slices.join('\n') + '\nthis.normalize = normalizeSessionOdooAddonItems;', sandbox);
  const manifest = { latestByAddon: { demo: { sessionId: 'latest' } } };
  const latest = sandbox.normalize([{ technical: 'demo', status: 'updated compatible' }], 'latest', manifest)[0];
  assert.equal(latest.tone, 'latest');
  assert.equal(latest.isLatest, true);
  assert.equal(JSON.stringify(latest), '{"technical":"demo","status":"updated compatible"}');
  assert.equal(sandbox.normalize([{ technical: 'demo', status: 'updated compatible' }], 'history', manifest)[0].tone, 'compat');
  assert.equal(sandbox.normalize([{ technical: 'demo', status: 'updated warning' }], 'history', manifest)[0].tone, 'warning');
  assert.equal(JSON.stringify(sandbox.normalize([{ technical: 'demo', status: '18.0.1 compatible' }], 'history', manifest)), '[]');
  assert.doesNotMatch(sidebarContent, /const tone = .*兼容/);
});

test('pure logic slice: status confirmation and geometry calculations', () => {
  // Extract pure functions from module02
  const extraHeightMatch = module02Content.match(/const SESSION_ODOO_ADDON_BASE_MARGIN = \d+;[\s\S]*?function getSessionOdooAddonsExtraHeight\([^)]*\)\s*\{[\s\S]*?\}/);
  assert.ok(extraHeightMatch, 'getSessionOdooAddonsExtraHeight found');

  const statusMatch = module02Content.match(/function isConfirmedOdooAddonStatus\([^)]*\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(statusMatch, 'isConfirmedOdooAddonStatus found');

  const sandbox = {};
  vm.runInNewContext(extraHeightMatch[0] + '\n' + statusMatch[0] + `
    this.extraHeight = getSessionOdooAddonsExtraHeight;
    this.isConfirmed = isConfirmedOdooAddonStatus;
  `, sandbox);

  // Height contract
  assert.equal(sandbox.extraHeight(0), 0);
  assert.equal(sandbox.extraHeight(1), 28);
  assert.equal(sandbox.extraHeight(2), 52);
  assert.equal(sandbox.extraHeight(3), 76);

  // Status filtering contract
  assert.equal(sandbox.isConfirmed('已更新至 1.2.0'), true);
  assert.equal(sandbox.isConfirmed('已升级'), true);
  assert.equal(sandbox.isConfirmed('18.0.1.0 -> 18.0.2.0 (保持兼容)'), true);
  assert.equal(sandbox.isConfirmed('未改动'), false);
  assert.equal(sandbox.isConfirmed('18.0.1.1.426（已保持兼容）'), false);
  assert.equal(sandbox.isConfirmed('未安装'), false);
  assert.equal(sandbox.isConfirmed('需人工审核'), false);
  assert.equal(sandbox.isConfirmed('已安装'), false);
  assert.equal(sandbox.isConfirmed(''), false);
});

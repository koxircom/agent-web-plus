'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const jiti = require('jiti').createJiti(__filename, { tsconfigPaths: true });
const {
  isLatestSessionForOdooAddon: isLatestSessionForOdooAddonImpl,
  isConfirmedOdooAddonStatus: isConfirmedOdooAddonStatusImpl,
  normalizeSessionOdooAddonItems: normalizeSessionOdooAddonItemsImpl,
  getSessionOdooAddonsExtraHeight: getSessionOdooAddonsExtraHeightImpl,
} = jiti('../../lib/sidebar/session-metadata.ts');

const storePath = path.join(__dirname, '../../lib/sidebar-decorations-store.ts');
const bootstrapPath = path.join(__dirname, '../../components/NativeClientBootstrap.tsx');
const nativeCssPath = path.join(__dirname, '../../app/enhancements.css');
const sidebarPath = path.join(__dirname, '../../components/SessionSidebar.tsx');

const storeContent = fs.readFileSync(storePath, 'utf8');
const bootstrapContent = fs.readFileSync(bootstrapPath, 'utf8');
const nativeCssContent = fs.readFileSync(nativeCssPath, 'utf8');
const globalsCssContent = fs.readFileSync(path.join(__dirname, '../../app/globals.css'), 'utf8');
const sidebarContent = fs.readFileSync(sidebarPath, 'utf8');
const sidebarHelpersContent = fs.readFileSync(path.join(__dirname, '../../components/session-sidebar/SessionSidebarItemHelpers.tsx'), 'utf8');

test('native decorations store retires all Odoo DOM rendering, fiber inspection and layout rewriting', () => {
  // DOM manipulation & fiber probing must be completely removed
  assert.doesNotMatch(storeContent, /function\s+syncSessionOdooAddonsRow\b/);
  assert.doesNotMatch(storeContent, /function\s+syncSessionOdooAddonsLayout\b/);
  assert.doesNotMatch(storeContent, /function\s+syncSessionOdooAddonsHeight\b/);
  assert.doesNotMatch(storeContent, /function\s+removeSessionOdooAddonsAll\b/);
  assert.doesNotMatch(storeContent, /function\s+ensureOdooAddonsLayoutStyle\b/);
  assert.doesNotMatch(storeContent, /__reactFiber/);
  assert.doesNotMatch(storeContent, /__reactProps/);
  assert.doesNotMatch(storeContent, /window\.__PI_ENH_SYNC_SESSION_ODOO_ADDONS__\s*=/);
});

test('native tags retire DOM rendering, instant coordinate offsets and observer repair', () => {
  for (const name of ['syncSessionTagsRow', 'removeSessionTagsRowAll', 'applyInstantVirtualListLayout']) {
    assert.equal(new RegExp('\\b' + name + '\\b').test(storeContent), false, name);
  }
  assert.match(storeContent, /syncSessionTagsNative/);
  assert.match(storeContent, /export function rerenderSessions\(/);
  assert.match(storeContent, /export function getSessionTagsForRow\(/);
  assert.equal(/hasSessionTagContentChange|\bsyncSessionTags\s*\(/.test(bootstrapContent), false);
});

test('disabled tag presentation leaves the durable mapping reader intact', () => {
  assert.ok(storeContent.includes('readSessionTagsDefinitionsNative()') && storeContent.includes('readSessionTagMappingsNative()'));
});

test('bootstrap removes legacy syncSessionOdooAddons from runtime startup', () => {
  assert.doesNotMatch(bootstrapContent, /\bsyncSessionOdooAddons\s*\(/);
});

test('native decorations store retains data-only manifest, extra height calculator and native rerender', () => {
  assert.match(storeContent, /export function getSessionOdooAddonsNative\b/);
  assert.match(storeContent, /export async function refreshSessionOdooAddonsManifestNative\b/);
  assert.match(storeContent, /cancelSessionOdooAddonsRefresh/);
  assert.match(storeContent, /result\?\.changed \|\| result\?\.contentChanged \|\| result\?\.versionChanged/);
  assert.match(storeContent, /rerenderSessions\(\)/);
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

test('SessionSidebar.tsx and store preserve native JSX ownership, aria labels and status tones', () => {
  assert.match(sidebarContent, /data-pi-native-session-odoo-addons="true"/);
  assert.match(sidebarContent, /className="pi-enh-session-odoo-addons"/);
  assert.match(sidebarContent, /odooAddonToneClass\(addon\)/);
  assert.match(sidebarHelpersContent, /is-latest/);
  assert.match(sidebarHelpersContent, /is-compat/);
  assert.match(sidebarHelpersContent, /is-warning/);
  assert.match(storeContent, /export interface EnhancementSessionOdooAddon/);
  assert.match(storeContent, /tone\?:/);
});

test('derived tone preserves latest precedence and the existing serializable data contract', () => {
  assert.equal(typeof isLatestSessionForOdooAddonImpl, 'function');
  assert.equal(typeof isConfirmedOdooAddonStatusImpl, 'function');
  const normalize = normalizeSessionOdooAddonItemsImpl;
  const manifest = { latestByAddon: { demo: { sessionId: 'latest' } } };
  const latest = normalize([{ technical: 'demo', status: 'updated compatible' }], 'latest', manifest)[0];
  assert.equal(latest.tone, 'latest');
  assert.equal(latest.isLatest, true);
  assert.equal(JSON.stringify(latest), '{"technical":"demo","status":"updated compatible"}');
  assert.equal(normalize([{ technical: 'demo', status: 'updated compatible' }], 'other', manifest)[0].tone, 'compat');
  assert.equal(normalize([{ technical: 'demo', status: 'updated warning' }], 'other', manifest)[0].tone, 'warning');
  assert.equal(JSON.stringify(normalize([{ technical: 'demo', status: '18.0.1 compatible' }], 'other', manifest)), '[]');
  assert.doesNotMatch(sidebarContent, /const tone = .*兼容/);
});

test('pure logic slice: status confirmation and geometry calculations', () => {
  const sandbox = {
    extraHeight: getSessionOdooAddonsExtraHeightImpl,
    isConfirmed: isConfirmedOdooAddonStatusImpl,
  };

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

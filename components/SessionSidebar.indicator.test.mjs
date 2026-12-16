import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const sidebarSource = fs.readFileSync(new URL('./session-sidebar/SessionSidebarPrimitives.tsx', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('./SessionSidebar.tsx', import.meta.url), 'utf8');
const globalsCss = fs.readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');

test('running indicator renders a 12px compact spinner with elongated comet trail and breathing head', () => {
  // Extract RunningSessionIndicator component source
  const fnMatch = sidebarSource.match(/function RunningSessionIndicator\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'RunningSessionIndicator must exist in SessionSidebar.tsx');
  const code = fnMatch[0];

  // 12px compact size for 11px meta row
  assert.match(globalsCss, /\.pi-running-session-indicator\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;/, 'Container span must be sized to 12px');
  assert.ok(code.includes('width="12"') && code.includes('height="12"'), 'SVG element must be sized to 12px');
  assert.ok(code.includes('viewBox="0 0 24 24"'), 'SVG viewBox must be 0 0 24 24');

  // Elongated trail (multiple arc segments with progressing opacity)
  assert.ok(code.includes('strokeOpacity="0.15"'), 'Elongated trail must start at faint tail end');
  assert.ok(code.includes('strokeOpacity="0.95"'), 'Elongated trail must culminate near head');

  // Head dot and breathing halo
  assert.ok(code.includes('pi-running-session-head'), 'Head dot element must exist');
  assert.ok(code.includes('pi-running-session-halo'), 'Head halo breathing element must exist');

  // No SVG defs or hardcoded IDs to guarantee no ID collision when multiple indicators co-exist
  assert.ok(!code.includes('<defs>'), 'No defs element allowed to prevent SVG collision');
  assert.ok(!code.includes('id='), 'No id attributes allowed in indicator SVG to avoid DOM ID collisions');

  // Semantic accessibility labels preserved
  assert.ok(code.includes('aria-label={t("sidebar.agentRunning")}'), 'Accessible label must be preserved');
  assert.ok(code.includes('title={t("sidebar.agentRunning")}'), 'Title must be preserved');
});

test('globals.css provides spin, head breathe, and prefers-reduced-motion support', () => {
  assert.ok(globalsCss.includes('.pi-running-session-indicator'), '.pi-running-session-indicator style rule missing');
  assert.ok(globalsCss.includes('.pi-running-session-spinner'), '.pi-running-session-spinner style rule missing');
  assert.ok(globalsCss.includes('.pi-running-session-head'), '.pi-running-session-head style rule missing');
  assert.ok(globalsCss.includes('.pi-running-session-halo'), '.pi-running-session-halo style rule missing');

  // Keyframes
  assert.match(globalsCss, /\.pi-running-session-spinner\s*\{[^}]*transform-origin:\s*center;/, 'Spinner must rotate around its visual center');
  assert.ok(globalsCss.includes('@keyframes pi-running-session-spin'), 'Spin keyframes missing');
  assert.ok(globalsCss.includes('@keyframes pi-running-session-breathe'), 'Head breathe keyframes missing');

  // Reduced motion
  const reducedIndicator = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.pi-running-session-spinner\s*\{\s*animation-duration:\s*2\.85s;\s*\}\s*\.pi-running-session-head,\s*\.pi-running-session-halo\s*\{\s*animation:\s*none;/;
  assert.match(globalsCss, reducedIndicator, 'reduced motion slows rotation while disabling decorative pulse');
});

test('status precedence chain in session metadata row remains intact and authoritative', () => {
  const metaIndex = sidebarSource.indexOf('className="pi-native-session-meta');
  assert.ok(metaIndex > 0, 'pi-native-session-meta container must exist');
  const metaSection = sidebarSource.slice(metaIndex, metaIndex + 3500);

  const waitingPos = metaSection.indexOf('waitingInfo ?');
  const runningPos = metaSection.indexOf('(isRunning || rowStatus === "running") ?');
  const unknownPos = metaSection.indexOf('rowStatus === "unknown" ?');
  const attentionPos = metaSection.indexOf('rowStatus === "attention" ?');
  const interruptedPos = metaSection.indexOf('rowStatus === "interrupted" ?');
  const unreadPos = metaSection.indexOf('isUnread ?');
  const timePos = metaSection.indexOf('formatRelativeTime(');

  assert.ok(waitingPos > 0, 'waitingInfo check missing');
  assert.ok(unknownPos > waitingPos, 'unknown state must follow waitingInfo');
  assert.ok(attentionPos > unknownPos, 'attention state must follow unknown');
  assert.ok(runningPos > attentionPos, 'a pending question must take priority over a stale running flag');
  assert.ok(interruptedPos > runningPos, 'interrupted state must follow running');
  assert.ok(unreadPos > interruptedPos, 'unread state must follow interrupted');
  assert.ok(timePos > unreadPos, 'relative time fallback must be preserved');
});
test('UnreadSessionIndicator uses crisp 6px solid blue dot without outer ring or halo', () => {
  const fnMatch = sidebarSource.match(/export function UnreadSessionIndicator\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'UnreadSessionIndicator must exist');
  const code = fnMatch[0];
  assert.ok(code.includes('pi-unread-session-indicator'), 'Unread container class missing');
  assert.ok(code.includes('pi-unread-session-dot'), 'Unread core dot class missing');
  assert.ok(!code.includes('<svg') && !code.includes('strokeWidth'), 'Dual-ring SVG target must be removed');
  assert.match(globalsCss, /\.pi-unread-session-indicator\s*\{[^}]*background:\s*transparent;/);
  assert.match(globalsCss, /\.pi-unread-session-dot\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px;[^}]*background:\s*#2563eb;[^}]*box-shadow:\s*none;/);
  assert.match(globalsCss, /html\.dark \.pi-unread-session-dot\s*\{[^}]*background:\s*#3b82f6;[^}]*box-shadow:\s*none;/);
  const projectFn = sidebarSource.match(/export function showProjectActivity[\s\S]*?\n\}/);
  assert.ok(projectFn && projectFn[0].includes('width: 6, height: 6') && !projectFn[0].includes('boxShadow'), 'Project dropdown unread dot must also be 6px without halo');
});

test('SessionSidebar keeps catalog, engine unread set, and piSelection synchronized for tab favicon', () => {
  const rawSidebar = fs.readFileSync(new URL('./SessionSidebar.tsx', import.meta.url), 'utf8');
  assert.match(rawSidebar, /setUnreadSessionIds\(restored\);[\s\S]*?\}, \[executionEngine\]\);/);
  assert.match(rawSidebar, /catalog: catalogSessions\.filter\(/);
  assert.match(rawSidebar, /piSelection: piTabSelectionRef\.current/);
});

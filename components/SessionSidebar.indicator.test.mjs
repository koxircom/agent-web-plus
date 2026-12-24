import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const primitivesSource = fs.readFileSync(new URL('./session-sidebar/SessionSidebarPrimitives.tsx', import.meta.url), 'utf8');
const rawSidebar = fs.readFileSync(new URL('./SessionSidebar.tsx', import.meta.url), 'utf8');
const sidebarSource = primitivesSource + '\n' + rawSidebar;
const globalsCss = fs.readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');

test('running indicator renders a 14px 2x2 four-dot breathing marquee without defs or IDs', () => {
  const start = primitivesSource.indexOf('export function RunningSessionIndicator(');
  assert.ok(start >= 0, 'RunningSessionIndicator must exist');
  const end = primitivesSource.indexOf('\nexport function UnreadSessionIndicator', start);
  const code = primitivesSource.slice(start, end > start ? end : undefined);

  assert.match(globalsCss, /\.pi-session-trailing-slot\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/, 'Unified trailing slot must be 16x16px');
  assert.ok(code.includes('pi-session-trailing-slot'), 'Running indicator must use unified trailing slot');
  assert.ok(code.includes('width="14"') && code.includes('height="14"'), 'SVG must be sized to 14px');
  assert.ok(code.includes('viewBox="0 0 16 16"'), 'SVG viewBox must be 0 0 16 16');
  assert.equal((code.match(/<circle /g) || []).length, 4, 'Must render exactly 4 dots in 2x2 grid');
  assert.ok(code.includes('pi-running-dot-1') && code.includes('pi-running-dot-2') && code.includes('pi-running-dot-3') && code.includes('pi-running-dot-4'), 'All 4 dot phase classes required');
  assert.ok(!code.includes('<defs>'), 'No defs element allowed');
  assert.ok(!code.includes('id='), 'No id attributes allowed');
  assert.ok(code.includes('aria-label={label}'), 'Accessible label must be preserved');
  assert.ok(code.includes('title={formatIndicatorTooltip(label, relativeTime)}'), 'Tooltip must include relative time');
});

test('globals.css provides clockwise breathing dot marquee and prefers-reduced-motion support', () => {
  assert.ok(globalsCss.includes('.pi-running-session-dots'), '.pi-running-session-dots style missing');
  assert.ok(globalsCss.includes('.pi-running-dot'), '.pi-running-dot style missing');
  assert.ok(globalsCss.includes('@keyframes pi-running-dot-marquee'), 'Marquee keyframes missing');
  assert.match(globalsCss, /\.pi-running-dot-1\s*\{[^}]*animation-delay:\s*-0\.48s;/, 'Dot 1 delay mismatch');
  assert.match(globalsCss, /\.pi-running-dot-2\s*\{[^}]*animation-delay:\s*-2\.28s;/, 'Dot 2 delay mismatch');
  assert.match(globalsCss, /\.pi-running-dot-3\s*\{[^}]*animation-delay:\s*-1\.68s;/, 'Dot 3 delay mismatch');
  assert.match(globalsCss, /\.pi-running-dot-4\s*\{[^}]*animation-delay:\s*-1\.08s;/, 'Dot 4 delay mismatch');
  assert.match(globalsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.pi-running-dot\s*\{\s*animation-duration:\s*4\.8s;/, 'Reduced motion must slow marquee cycle');
});

test('SVG status indicators for attention, interrupted, and unknown live in the unified trailing slot', () => {
  for (const [fnName, status, label] of [
    ['AttentionSessionIndicator', 'attention', '待回复'],
    ['InterruptedSessionIndicator', 'interrupted', '异常停止'],
    ['UnknownSessionIndicator', 'unknown', '状态待确认'],
  ]) {
    const start = primitivesSource.indexOf(`export function ${fnName}(`);
    assert.ok(start >= 0, `${fnName} must exist`);
    const chunk = primitivesSource.slice(start, start + 900);
    assert.ok(chunk.includes('pi-session-trailing-slot'), `${fnName} must use unified trailing slot`);
    assert.ok(chunk.includes(`data-pi-session-status="${status}"`), `${fnName} status data attr missing`);
    assert.ok(chunk.includes(`aria-label="${label}"`), `${fnName} aria-label missing`);
    assert.ok(chunk.includes('<svg'), `${fnName} must render SVG icon`);
    assert.ok(!chunk.includes('<defs>'), `${fnName} must not contain defs`);
  }
});

test('SessionSidebar places all status indicators and time in a single trailing slot after the title text', () => {
  const titleTextPos = rawSidebar.indexOf('className="pi-native-session-title-text"');
  const runningPos = rawSidebar.indexOf('<RunningSessionIndicator relativeTime=');
  const unknownPos = rawSidebar.indexOf('<UnknownSessionIndicator relativeTime=', runningPos);
  const attentionPos = rawSidebar.indexOf('<AttentionSessionIndicator relativeTime=', unknownPos);
  const interruptedPos = rawSidebar.indexOf('<InterruptedSessionIndicator relativeTime=', attentionPos);
  const unreadPos = rawSidebar.indexOf('<UnreadSessionIndicator relativeTime=', interruptedPos);
  const timePos = rawSidebar.indexOf('className="pi-native-session-time pi-native-session-meta"', unreadPos);

  assert.ok(titleTextPos > 0, 'title text span missing');
  assert.ok(runningPos > titleTextPos, 'running indicator must follow title text');
  assert.ok(unknownPos > runningPos, 'unknown must follow running');
  assert.ok(attentionPos > unknownPos, 'attention must follow unknown');
  assert.ok(interruptedPos > attentionPos, 'interrupted must follow attention');
  assert.ok(unreadPos > interruptedPos, 'unread must follow interrupted');
  assert.ok(timePos > unreadPos, 'relative time fallback must follow unread');

  const beforeTitle = rawSidebar.slice(Math.max(0, titleTextPos - 500), titleTextPos);
  assert.ok(!beforeTitle.includes('<RunningSessionIndicator'), 'No leading running indicator before title');
  assert.ok(!beforeTitle.includes('<UnreadSessionIndicator'), 'No leading unread indicator before title');
});

test('UnreadSessionIndicator uses crisp 6px solid blue dot without outer ring or halo', () => {
  const start = primitivesSource.indexOf('export function UnreadSessionIndicator(');
  const end = primitivesSource.indexOf('\nexport function AttentionSessionIndicator', start);
  const code = primitivesSource.slice(start, end);
  assert.ok(code.includes('pi-unread-session-indicator'), 'Unread container class missing');
  assert.ok(code.includes('pi-session-trailing-slot'), 'Unread must use trailing slot');
  assert.ok(code.includes('pi-unread-session-dot'), 'Unread core dot class missing');
  assert.ok(!code.includes('<svg') && !code.includes('strokeWidth'), 'Dual-ring SVG target must be removed');
  assert.match(globalsCss, /\.pi-unread-session-indicator\s*\{[^}]*background:\s*transparent;/);
  assert.match(globalsCss, /\.pi-unread-session-dot\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px;[^}]*background:\s*#2563eb;[^}]*box-shadow:\s*none;/);
  assert.match(globalsCss, /html\.dark \.pi-unread-session-dot\s*\{[^}]*background:\s*#3b82f6;[^}]*box-shadow:\s*none;/);
  const projectFn = sidebarSource.match(/export function showProjectActivity[\s\S]*?\n\}/);
  assert.ok(projectFn && projectFn[0].includes('width: 6, height: 6') && !projectFn[0].includes('boxShadow'), 'Project dropdown unread dot must also be 6px without halo');
});

test('SessionSidebar keeps catalog, engine unread set, and piSelection synchronized for tab favicon', () => {
  assert.match(rawSidebar, /setUnreadSessionIds\(restored\);[\s\S]*?\}, \[executionEngine\]\);/);
  assert.match(rawSidebar, /catalog: catalogSessions\.filter\(/);
  assert.match(rawSidebar, /piSelection: piTabSelectionRef\.current/);
});

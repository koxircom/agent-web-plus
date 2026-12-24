import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const menu = read("components/SessionRowMenu.tsx");
const actions = read("lib/session-row-menu-actions.ts");
const glass = read("hooks/useLiquidGlassMenu.ts");
const sidebar = read("components/SidebarMenu.tsx");
const sidebarCss = read("app/sidebar-menu.css");
const globals = read("app/globals.css");
const layout = read("app/layout.tsx");

test("v1.52.5 menu anchors with layout sizes and never moves when submenus open", () => {
  assert.match(menu, /main\.offsetWidth/);
  assert.match(menu, /main\.offsetHeight/);
  assert.match(menu, /main\.scrollHeight \+ main\.offsetHeight - main\.clientHeight/);
  assert.match(menu, /child\.offsetWidth/);
  assert.match(menu, /child\.offsetHeight/);
  assert.match(menu, /child\.scrollHeight \+ child\.offsetHeight - child\.clientHeight/);
  assert.doesNotMatch(menu, /getBoundingClientRect\(\)/);
  assert.match(menu, /\[x, y, batch\.active, error, batch\.ids\.length\]/);
  assert.doesNotMatch(menu, /position\.x, position\.y/);
  assert.match(menu, /syncKey: `\$\{batch\.active \? 1 : 0\}`/);
  assert.doesNotMatch(menu, /syncKey: `\$\{view\}:\$\{batch\.active/);
  assert.match(menu, /fitChildrenRef\.current = fitChildren/);
  assert.match(menu, /fitChildrenRef\.current\(\)/);
  assert.match(actions, /SESSION_MENU_VIEWPORT_MARGIN = 12/);
  assert.match(actions, /Math\.max\(safeMargin, Math\.min\(y, Math\.max\(safeMargin, viewportHeight - height - safeMargin\)\)\)/);
});

test("v1.52.5 tag rows use solid dots, clean checks and hover edit buttons", () => {
  assert.doesNotMatch(menu, /○/);
  assert.match(menu, /pi-native-session-menu-tag-dot/);
  assert.match(menu, /pi-native-session-menu-tag-name/);
  assert.match(menu, /pi-native-session-menu-tag-check/);
  assert.match(menu, /data-edit-tag="true"/);
  assert.match(menu, /openTagEditor\(tag, event\.currentTarget\)/);
  assert.match(menu, /closeTagEditor\(/);
  assert.match(menu, /mixed \? "−" : checked \? "✓" : ""/);
  assert.match(globals, /\.pi-native-session-menu-tag-name\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.doesNotMatch(globals, /\.pi-native-session-menu-tag-row button:first-child span:last-child/);
  assert.match(globals, /\.pi-native-session-menu-tag-row button\.pi-native-session-menu-tag-edit/);
});

test("v1.52.5 menu safe margin and damped float cannot cross the viewport edge", () => {
  assert.match(globals, /width:\s*min\(280px, calc\(100vw - 24px\)\)/);
  assert.match(globals, /max-height:\s*calc\(100dvh - 24px\)/);
  assert.match(globals, /\.pi-native-session-cascade\{inset:12px auto auto 50%!important;/);
  assert.match(glass, /const PANEL_EDGE_SAFE_MARGIN = 12;/);
  assert.match(glass, /let appliedDy = 0;/);
  assert.match(glass, /const minDy = viewportTop \+ PANEL_EDGE_SAFE_MARGIN - baseTop;/);
  assert.match(glass, /const maxDy = viewportBottom - PANEL_EDGE_SAFE_MARGIN - baseBottom;/);
  assert.match(glass, /dy = lower <= upper \? Math\.max\(lower, Math\.min\(upper, dy\)\) : 0;/);
  assert.match(sidebar, /const MENU_MARGIN = 12;/);
  assert.match(sidebar, /surface\.offsetWidth \|\| DEFAULT_MENU_WIDTH/);
  assert.match(sidebar, /surface\.offsetHeight/);
  assert.doesNotMatch(sidebar, /surface\.getBoundingClientRect\(\)/);
  assert.match(sidebarCss, /max-width:\s*calc\(100vw - 24px\)/);
  assert.match(sidebarCss, /max-height:\s*min\(calc\(var\(--app-viewport-height, 100dvh\) - 24px\), 480px\)/);
});

test("v1.52.5 MiSans VF is self-hosted with zero CDN references and license retained", () => {
  assert.match(globals, /--font-sans:\s*'MiSans VF',\s*'MiSans',\s*var\(--font-inter\)/);
  assert.doesNotMatch(globals, /'Noto Sans SC'/);
  assert.match(globals, /\.markdown-body\s*\{[^}]*font-weight:\s*400;/);
  assert.match(globals, /\.markdown-body\s*\{[^}]*letter-spacing:\s*0;/);
  assert.match(globals, /\.markdown-body strong\s*\{[^}]*font-weight:\s*600;/);
  assert.match(layout, /<link rel="stylesheet" href="\/fonts\/misans\/MiSansVF\.css" \/>/);

  const fontDir = path.join(ROOT, "public/fonts/misans");
  const css = fs.readFileSync(path.join(fontDir, "MiSansVF.css"), "utf8");
  const urls = [...css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map((match) => match[1]);
  assert.ok(urls.length >= 50, `expected full MiSans VF subset set, got ${urls.length}`);
  assert.ok(urls.every((url) => url.startsWith("/fonts/misans/") && url.endsWith(".woff2")), "all fonts must be local /fonts/misans/ woff2");
  assert.doesNotMatch(css, /https?:\/\//);
  assert.doesNotMatch(css, /\/\/cdn\./);
  assert.equal((css.match(/@font-face/g) || []).length, urls.length);
  assert.equal((css.match(/font-display:swap/g) || []).length, urls.length);
  assert.match(css, /unicode-range:/);
  for (const url of urls) {
    assert.ok(fs.existsSync(path.join(fontDir, path.basename(url))), `missing font subset ${url}`);
  }
  assert.ok(fs.existsSync(path.join(fontDir, "LICENSE.txt")), "MiSans license must be retained");
  assert.match(fs.readFileSync(path.join(fontDir, "LICENSE.txt"), "utf8"), /Apache License/);
  const provenance = JSON.parse(fs.readFileSync(path.join(fontDir, "PROVENANCE.json"), "utf8"));
  assert.equal(provenance.family, "MiSans VF");
  assert.equal(provenance.license, "Apache-2.0");
  assert.equal(provenance.selfHosted, true);
});

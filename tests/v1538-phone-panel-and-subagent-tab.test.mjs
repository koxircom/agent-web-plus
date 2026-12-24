import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "./PhoneScreenPanel.css": "next/dist/compiled/server-only/empty.js",
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { PhoneScreenPanel } = await jiti.import("../components/PhoneScreenPanel.tsx");
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");

test("AppShell never auto-opens phone screen drawer and exposes sidebar phone shortcut gated by enhancement toggle", async () => {
  const [appShell, topBar, sidebar, catalogRaw] = await Promise.all([
    readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/AppShellTopBar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/native-plugin-registry-catalog.json", import.meta.url), "utf8"),
  ]);

  // Manual-open only: no auto-open logic or PHONE_TOOL_ACTIVE_EVENT listener in AppShell
  assert.doesNotMatch(appShell, /autoOpenPhoneForRun/);
  assert.doesNotMatch(appShell, /autoOpenedPhoneRunKeysRef/);
  assert.doesNotMatch(appShell, /PHONE_TOOL_ACTIVE_EVENT/);

  // Unconditional bridge probe works without an active session
  assert.match(appShell, /useEffect\(\(\) => \{\s*void probePhoneBridge\(\);\s*\}, \[probePhoneBridge\]\);/);

  // Sidebar shortcut button sits strictly between WebUserFooterBadge and SettingsShortcuts
  const footerMatch = sidebar.match(/<div[^>]*className="sidebar-footer-bar"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(footerMatch, "sidebar-footer-bar should exist");
  const userIdx = footerMatch[1].indexOf("<WebUserFooterBadge");
  const phoneIdx = footerMatch[1].indexOf('data-sidebar-phone-screen="true"');
  const settingsIdx = footerMatch[1].indexOf("<SettingsShortcuts");
  assert.ok(userIdx >= 0 && phoneIdx > userIdx && settingsIdx > phoneIdx, "phone shortcut must sit between account badge and settings button");

  // Enhancement plugin defaults to enabled so connected phone shows button by default
  const catalog = JSON.parse(catalogRaw);
  const plugin = catalog.plugins.find((p) => p.id === "sidebar-phone-screen-shortcut");
  assert.ok(plugin, "sidebar-phone-screen-shortcut must be registered");
  assert.equal(plugin.defaultEnabled, true);

  // TopBar subagent toggle brings Subagents tab to front when covered by Phone tab instead of closing drawer
  assert.match(topBar, /handleToggleSubagentsWorkTab\s*=\s*\(\)\s*=>\s*\{[\s\S]*?if \(subagentsCurrent\)\s*\{\s*closeWorkTab\?\.\("subagents"\);\s*\}\s*else if \(typeof openSubagentsWorkTab === "function"\)\s*\{\s*openSubagentsWorkTab\(\);/);
});

test("PhoneScreenPanel defaults to maximum-canvas collapsed state with no horizontal header/nav bar and zero-overlap vertical rail", async () => {
  // Standalone default (hideInlineToggle = false): non-overlapping flex collapsed rail
  const standaloneHtml = renderToStaticMarkup(React.createElement(PhoneScreenPanel, { active: true, locale: "zh-CN" }));
  assert.match(standaloneHtml, /data-phone-controls-open="false"/);
  assert.match(standaloneHtml, /data-phone-controls-state="collapsed"/);
  assert.match(standaloneHtml, /data-phone-controls-toggle="true"/);
  assert.match(standaloneHtml, /aria-expanded="false"/);
  assert.doesNotMatch(standaloneHtml, /phone-screen-rail-collapsed/);
  assert.doesNotMatch(standaloneHtml, /phone-screen-header/);
  assert.doesNotMatch(standaloneHtml, /phone-screen-nav-bar/);
  assert.doesNotMatch(standaloneHtml, />手机画面<|>实时画面</);
  assert.doesNotMatch(standaloneHtml, /aria-label="返回"|aria-label="桌面"|aria-label="多任务"/);

  // AppShell controlled mode (hideInlineToggle = true, controlsOpen = false): stage only, 0 inline overlay
  const controlledHtml = renderToStaticMarkup(React.createElement(PhoneScreenPanel, {
    active: true,
    locale: "zh-CN",
    controlsOpen: false,
    hideInlineToggle: true,
  }));
  assert.match(controlledHtml, /data-phone-controls-open="false"/);
  assert.doesNotMatch(controlledHtml, /data-phone-controls-toggle="true"/);
  assert.doesNotMatch(controlledHtml, /phone-screen-rail/);

  // Source & CSS verify vertical rail, overlay text bar, 100% max-height stage image, and zero floating collapsed pill
  const [tsx, css] = await Promise.all([
    readFile(new URL("../components/PhoneScreenPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/PhoneScreenPanel.css", import.meta.url), "utf8"),
  ]);
  assert.match(tsx, /awp-phone-controls-open/);
  assert.match(tsx, /data-phone-controls-state="expanded"/);
  assert.match(tsx, /phone-screen-text-overlay/);

  assert.doesNotMatch(css, /\.phone-screen-rail-collapsed\b/);
  assert.match(css, /\.phone-screen-panel\s*\{[\s\S]*?flex-direction:\s*row/);
  assert.match(css, /\.phone-screen-img\s*\{[\s\S]*?max-height:\s*100%/);
  assert.match(css, /\.phone-screen-img\s*\{[\s\S]*?height:\s*auto/);
  assert.match(tsx, /ResizeObserver/);
  assert.match(tsx, /fitFrameStyle/);
  assert.doesNotMatch(css, /calc\(100vh\s*-\s*156px\)/);
  assert.match(css, /\.phone-screen-rail\s*\{[\s\S]*?flex-direction:\s*column/);
  assert.match(css, /\.phone-screen-text-overlay\s*\{[\s\S]*?position:\s*absolute/);
});

test("ComposerQueue distinguishes steer/follow-up/running status dots with hover tooltips and uses box-shadow focus-visible highlights", async () => {
  const html = renderToStaticMarkup(React.createElement(ComposerQueue, {
    sessionId: "v1538-dots",
    isStreaming: true,
    onStop: () => {},
    queuedMessages: {
      steering: ["正在执行的消息", "进入引导队列的消息"],
      followUp: ["等待本轮结束的消息"],
      deliveryStates: [{ status: "running" }, { status: "queued" }, { status: "queued" }],
    },
  }));

  assert.match(html, /data-queue-dot-kind="running"[^>]*data-tooltip="正在执行中"/);
  assert.match(html, /data-queue-dot-kind="steer"[^>]*data-tooltip="已加入引导队列 · 当前步骤结束后立即切入"/);
  assert.match(html, /data-queue-dot-kind="follow-up"[^>]*data-tooltip="已排队 · 本轮结束后发送（点 → 可提前引导）"/);
  assert.doesNotMatch(html, /class="pi-enh-queue-processing"[^>]*\stitle="/);

  const css = await readFile(new URL("../components/ComposerQueue.css", import.meta.url), "utf8");
  assert.match(css, /\[data-queue-dot-kind="steer"\][\s\S]*?#3b82f6/);
  assert.match(css, /:is\(\.pi-enh-queue-sort,\s*\.pi-enh-queue-image-badge,\s*\.pi-enh-queue-text\):focus-visible:not\(:disabled\)\s*\{[^}]*box-shadow:\s*inset 0 0 0 1\.5px/);
});

test("v1.53.8 SemVer metadata stays synchronized across all 4 release files", async () => {
  const [pkgRaw, manifestRaw, changelog, releaseDoc] = await Promise.all([
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../enhancements/modules/manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/releases/v1.53.8.md", import.meta.url), "utf8"),
  ]);
  const pkg = JSON.parse(pkgRaw);
  const manifest = JSON.parse(manifestRaw);
  assert.match(pkg.version, /^1\.53\.[89]\d*$|^1\.53\.\d{2,}$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.edition, `koxir-standalone-${pkg.version}`);
  assert.match(changelog, /^## \[1\.53\.8\]/m);
  assert.match(releaseDoc, /^# Release v1\.53\.8/m);
});

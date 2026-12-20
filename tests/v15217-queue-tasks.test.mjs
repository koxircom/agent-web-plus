import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const toolbar = fs.readFileSync(new URL("../components/chat-window/QuoteSelectionToolbar.tsx", import.meta.url), "utf8");
const queueCss = fs.readFileSync(new URL("../components/ComposerQueue.css", import.meta.url), "utf8");
const sessionRoute = fs.readFileSync(new URL("../app/api/sessions/[id]/route.ts", import.meta.url), "utf8");
const usageSummary = fs.readFileSync(new URL("../components/SessionUsageSummary.tsx", import.meta.url), "utf8");
const topBar = fs.readFileSync(new URL("../components/app-shell/AppShellTopBar.tsx", import.meta.url), "utf8");

test("Ctrl+L quote shortcut is bound in capture phase without visible shortcut hint", () => {
  assert.ok(toolbar.includes("isQuoteSelectionShortcut"));
  assert.ok(toolbar.includes("Control+L"));
  assert.ok(toolbar.includes("addEventListener(\"keydown\", onKeyDown, true)"));
  assert.ok(toolbar.includes("event.preventDefault()"));
  assert.ok(toolbar.includes("aria-keyshortcuts=\"Control+L\""));
  assert.equal(/Quote\s*Ctrl\+L|Side Question\s*Ctrl\+E/.test(toolbar), false);
  assert.equal(toolbar.includes(">Ctrl+L<"), false);
});

test("queue resizer line is hidden on hover and only shown while dragging", () => {
  assert.doesNotMatch(queueCss, /\.pi-enh-queue-resizer:hover[^{]*\.pi-enh-queue-resizer-line/);
  assert.match(queueCss, /\.pi-enh-queue-resizer-line\s*\{[^}]*opacity:\s*0;/);
  assert.match(queueCss, /\.pi-enh-queue-resizer\.pi-enh-queue-resizing\s+\.pi-enh-queue-resizer-line\s*\{[^}]*opacity:\s*0\.95;/);
});

test("session info context usage falls back to persisted usage without placeholder spinner styling", () => {
  assert.ok(sessionRoute.includes("derivePiContextUsageFromMessages"));
  assert.ok(sessionRoute.includes("resolveModelContextWindow"));
  assert.ok(sessionRoute.includes("usage: fallbackUsage"));
  assert.ok(usageSummary.includes("clampedPercent==null&&ctx?.postCompaction?'2.5 2.5':undefined"));
  assert.equal(usageSummary.includes("contextUsageUnavailableReason)?'2.5 2.5'"), false);
  assert.ok(topBar.includes("sessionStats.contextUsage"));
});

test("null sessionStats guard: toolbar and topbar never dereference sessionStats when no session is selected", () => {
  const toolbar = fs.readFileSync(new URL("../components/app-shell/AppShellToolbar.tsx", import.meta.url), "utf8");
  const topBar = fs.readFileSync(new URL("../components/app-shell/AppShellTopBar.tsx", import.meta.url), "utf8");
  assert.equal(toolbar.includes("sessionStats?.sessionId === selectedSession?.id"), false);
  assert.ok(toolbar.includes("sessionStats && selectedSession?.id && sessionStats.sessionId === selectedSession.id"));
  assert.ok(topBar.includes("selectedSession?.id && sessionStats.sessionId === selectedSession.id"));
});

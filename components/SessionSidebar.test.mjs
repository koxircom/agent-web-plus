import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { getSessionListIndices, SESSION_LIST_ITEM_HEIGHT } = await jiti.import("./SessionSidebar.tsx");
if (typeof SESSION_LIST_ITEM_HEIGHT !== "number") { const mod = await jiti.import("./session-sidebar/SessionSidebarPrimitives.tsx"); globalThis.__TEST_SESSION_ITEM_HEIGHT = mod.SESSION_LIST_ITEM_HEIGHT; }
const ROW_H = typeof SESSION_LIST_ITEM_HEIGHT === "number" ? SESSION_LIST_ITEM_HEIGHT : globalThis.__TEST_SESSION_ITEM_HEIGHT;

const source = [
  await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarPrimitives.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarExplorerSection.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarWorktreeSwitcher.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/useSessionSidebarListLayout.ts", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarSessionList.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/useSessionSidebarCatalogEffects.ts", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarItemHelpers.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/useSessionSidebarPinAndRead.ts", import.meta.url), "utf8"),
].join("\n");
const globalStyles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const enhancementStyles = await readFile(new URL("../app/enhancements.css", import.meta.url), "utf8");
const sessionItemSource = source.slice(source.indexOf("function SessionItem("));

test("scrolling keeps the focused session and the viewport mounted without expanding the whole window", () => {
  for (const [scrollTop, focusedIndex] of [[0, 1999], [10000, 0]]) {
    const indices = getSessionListIndices(2000, scrollTop, 335, focusedIndex);
    const firstVisible = Math.floor(scrollTop / ROW_H);
    const lastVisible = Math.ceil((scrollTop + 335) / ROW_H) - 1;
    for (let index = firstVisible; index <= lastVisible; index++) assert.ok(indices.includes(index));
    assert.ok(indices.includes(focusedIndex));
    const visibleCount = lastVisible - firstVisible + 1;
    assert.ok(indices.length >= visibleCount);
    assert.ok(indices.length <= visibleCount + 18);
    assert.equal(new Set(indices).size, indices.length);
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  }
  const expectedNoFocus = getSessionListIndices(2000, 0, 335);
  assert.equal(getSessionListIndices(2000, 0, 335, 3).length, expectedNoFocus.length);
  const blurred = getSessionListIndices(2000, 10000, 335);
  assert.ok(blurred.length >= Math.ceil(335 / ROW_H));
  assert.ok(!blurred.includes(0));
});

test("keeps the open menu row mounted after focus leaves and the list scrolls away", () => {
  const scrollTop = 10000;
  const viewportHeight = 335;
  const before = getSessionListIndices(2000, scrollTop, viewportHeight);
  const retained = getSessionListIndices(2000, scrollTop, viewportHeight, -1, undefined, [0]);
  assert.ok(!before.includes(0));
  assert.ok(retained.includes(0));
  assert.equal(new Set(retained).size, retained.length);
  assert.deepEqual(retained, [...retained].sort((a, b) => a - b));
  assert.match(source, /const \[openMenuSessionId, setOpenMenuSessionId\]/);
  assert.match(source, /onMenuSessionChange\?\.\(session\.id, true/);
  assert.match(sessionItemSource, /onMenuSessionChange\?\.\(session\.id, false\)/);
  assert.match(source, /openMenuAnchor && openMenuSessionId === openMenuAnchor\.sessionId && \(\s*<SessionRowMenu/);
  assert.match(source, /onArchiveStarted=\{retainBatchMenuOwner\}/);
  assert.match(source, /previousSelectedSessionIdForMenuRef/);
  assert.match(source, /if \(!rowIsVisible && retainedBatchMenuSessionId !== openMenuSessionId\) \{\s*setOpenMenuSessionId\(null\)/);
  assert.match(source, /listMode === "recent"\s*\?\s*recentDateGroups\.flatMap\(\(group\) => group\.families\)\s*:\s*sessionFamilies/);
});

test("unread bridge updates synchronous readback before scheduling React state", () => {
  const bridgeStart = source.indexOf("setUnreadSession: (sessionId: string, isUnread: boolean, explicit = false) => {");
  const bridgeEnd = source.indexOf("isSessionUnread:", bridgeStart);
  const bridge = source.slice(bridgeStart, bridgeEnd);
  const refSync = bridge.indexOf("sidebarBridgeStateRef.current.unreadSessionIds = next;");
  const reactUpdate = bridge.indexOf("setUnreadSessionIds((prev) => {");
  assert.ok(bridgeStart >= 0 && bridgeEnd > bridgeStart);
  assert.ok(refSync >= 0 && reactUpdate > refSync);
  assert.match(bridge, /const next = new Set\(sidebarBridgeStateRef\.current\.unreadSessionIds\)/);
});

test("session windows stay valid after a project shrinks and before the viewport is measured", () => {
  assert.deepEqual(getSessionListIndices(5, 80000, 335, 1999), [0, 1, 2, 3, 4]);
  assert.deepEqual(getSessionListIndices(0, 80000, 335, 1999), []);
  assert.ok(getSessionListIndices(2000, 0, 0).length >= 1);
});

test("replaced row actions never render a legacy delete or rename control", () => {
  assert.doesNotMatch(sessionItemSource, /pi-enh-native-session-actions|handleDeleteClick|performDelete|setConfirmDelete/);
  assert.match(sessionItemSource, /row\.addEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);
  assert.match(sessionItemSource, /row\.removeEventListener\(SESSION_ROW_RENAME_EVENT, rename\)/);
});

test("persists and exposes a vertical session/explorer resize handle", () => {
  assert.match(source, /axis: "vertical"/);
  assert.match(source, /storageKey: "pi-web:sidebar-session-pane-height"/);
  assert.match(source, /Math\.round\(\(paneHeight \+ explorerHeight\) \/ 2\)/);
  assert.match(source, /ref=\{sessionPaneRef\}[\s\S]*?<SessionSearch/);
  assert.match(source, /data-resize-handle="sidebar-sections"/);
  assert.match(source, /sidebar-section-resize-handle/);
  assert.match(globalStyles, /\.sidebar-section-resize-handle:focus-visible::after/);
  assert.doesNotMatch(globalStyles, /\.sidebar-section-resize-handle:focus-visible \{[^}]*outline: 2px solid var\(--accent\)/);
  assert.match(globalStyles, /\.sidebar-section-resize-handle::after[\s\S]*?background: transparent/);
  assert.match(source, /borderTop: "1px solid var\(--border\)"/);
  assert.match(source, /var\(--sidebar-session-pane-height, 320px\)/);
  assert.match(source, /minHeight: explorerOpen \? EXPLORER_PANE_MIN_HEIGHT : 0/);
});

test("does not register row-level session deletion shortcuts", () => {
  assert.doesNotMatch(sessionItemSource, /const handleKeyDown/);
  assert.doesNotMatch(sessionItemSource, /onKeyDown=\{handleKeyDown\}/);
  assert.doesNotMatch(sessionItemSource, /event\.key === ["'](?:Delete|Backspace)["']/);
  const rowOpeningTag = sessionItemSource.match(/<div\s+ref=\{rowRef\}[\s\S]*?>/)?.[0] ?? "";
  assert.ok(rowOpeningTag, "expected SessionItem row element");
  assert.match(rowOpeningTag, /tabIndex=\{renaming \|\| isUnselectablePending \? -1 : 0\}/);
});

test("polls running sessions with a slower background interval", () => {
  assert.doesNotMatch(source, /new EventSource\("\/api\/agent\/running\/events"\)/);
  assert.match(source, /fetch\(runningUrl,\s*\{/);
  assert.match(source, /const BACKGROUND_STATUS_POLL_MS = 8000/);
  assert.match(source, /document\.visibilityState === "visible" \? RUNNING_SESSIONS_POLL_MS : BACKGROUND_STATUS_POLL_MS/);
  assert.match(source, /document\.visibilityState !== "visible"/);
  assert.match(source, /document\.addEventListener\("visibilitychange", onVisibilityChange\)/);
});

test("exposes the polled running-session set to the shell", () => {
  assert.match(source, /onRunningSessionIdsChange\?: \(ids: Set<string>\) => void/);
  assert.match(source, /onRunningSessionIdsChange\?\.\(runningSessionIds\)/);
});

test("exposes the loaded session catalog to the shell", () => {
  assert.match(source, /onSessionsChange\?: \(sessions: SessionInfo\[\]\) => void/);
  assert.match(source, /onSessionsChange\?\.\(serverSessions\)/);
  assert.match(source, /updateSessionPreloadCatalog\(allSessions\.filter\(\(session\) => !session\.submissionPending\)/);
  assert.match(source, /getRawSessions:.*filter\(\(session\) => !session\.submissionPending\)/);
});

test("subagent completion stays silent and never becomes unread", () => {
  assert.match(source, /completionNotificationSuppressedSessionIds\?: string\[\]/);
  assert.match(
    source,
    /completedWithNotifications = completedInBackground\.filter\([\s\S]*?!previousSuppressedCompletionSessionIdsRef\.current\.has\(id\)[\s\S]*?!knownSubagentIds\.has\(id\)/,
  );
  assert.match(source, /unreadCompletions\.forEach\(\(id\) => next\.add\(id\)\)/);
  assert.match(source, /if \(completedWithNotifications\.length > 0\) \{\s*onBackgroundTaskDone\?\.\(\)/);
  assert.match(
    source,
    /filter\(\(session\) => session\.relation\?\.kind !== "subagent" && session\.relation\?\.kind !== "swarm_worker"\)[\s\S]*?unreadEligibleIds\.has\(id\)/,
  );
});

test("includes project activity counts in accessible labels", () => {
  assert.match(
    source,
    /aria-label=\{`\$\{t\("sidebar\.agentRunning"\)\} \(\$\{activity\.running\}\)`\}/,
  );
  assert.match(
    source,
    /aria-label=\{`\$\{t\("sidebar\.newSessionActivity"\)\} \(\$\{activity\.unread\}\)`\}/,
  );
});

test("shows the interrupted state on the exact session row", () => {
  assert.match(
    sessionItemSource,
    /rowStatus === "interrupted"[\s\S]*?<InterruptedSessionIndicator /,
  );
});

test("formats session timestamps with the compact relative time helper", () => {
  assert.match(source, /import \{ formatCompactRelativeTime \} from "@\/lib\/i18n\/format"/);
  assert.match(sessionItemSource, /const \{ locale, t \} = useI18n\(\)/);
  assert.match(sessionItemSource, /formatCompactRelativeTime\(session\.nativeUpdatedAt \?\? session\.modified, initialRenderTime\)/);
});

test("does not persist an unchanged fallback title ending in whitespace", () => {
  assert.match(
    sessionItemSource,
    /const name = renameValue\.trim\(\);[\s\S]*?if \(renameValue === title \|\| name === \(session\.name \?\? ""\)\) \{\s*cancelRename\(\);\s*return;\s*\}/,
  );
  assert.doesNotMatch(sessionItemSource, /window\.alert\(/);
  assert.match(sessionItemSource, /setRenameError\(/);
});

test("native React owns touch and desktop row menus without an injected menu event", () => {
  assert.match(sessionItemSource, /const openContextMenu[\s\S]*?setMenuPoint\(/);
  assert.match(source, /<SessionRowMenu/);
  assert.doesNotMatch(sessionItemSource, /dispatchSessionRowContextMenu|data-pi-native-session-pin/);
  assert.match(
    sessionItemSource,
    /onContextMenu=\{renaming \? undefined : handleContextMenu\}/,
  );
});

test("lifecycle refreshes bypass the cache while cross-window polling reuses it", () => {
  assert.match(source, /function sessionListUrl\(summary: boolean, force: boolean, engine: "pi" \| "codex" \| "acp", connectionId\?: string \| null\)/);
  assert.ok(source.includes("summary ? `/api/sessions?engine=${engine}&summary=1`"));
  assert.ok(source.includes("force ? `/api/sessions?engine=${engine}&force=1`"));
  assert.match(source, /cache: "no-store"/);
  // First paint uses the cheap summary listing, then hydrates after a delay.
  assert.match(source, /loadSessions\(true, false, true\)/);
  assert.match(source, /setTimeout\(\(\) => \{[\s\S]*?void loadSessions\(false, true\)/);
  // Catalog hydration must not hold the lightweight status poll open.
  assert.match(source, /data\.sessionListVersion !== sessionListVersionRef\.current[\s\S]*?void loadSessions\(\)/);
  assert.doesNotMatch(source, /sessionRefreshDone|sessionRefreshTimerRef|title=\{t\("sidebar\.refresh"\)\}/);
  assert.match(source, /loadSessions\(false, true\);[\s\S]*?onBackgroundTaskDone/);
});

test("does not expose disk-backed actions for transient sessions", () => {
  assert.match(sessionItemSource, /if \(session\.transient \|\| session\.submissionPending\) return false;/);
});

test("allows clicking non-draft submissionPending rows and exposes inline discard", async () => {
  const helpersSource = await readFile(new URL("./session-sidebar/SessionSidebarItemHelpers.tsx", import.meta.url), "utf8");
  assert.match(sessionItemSource, /const isUnselectablePending = Boolean\(session\.submissionPending && session\.id\.startsWith\("new:"\)\);/);
  assert.match(sessionItemSource, /<PendingDiscardButton[\s\S]*?onConfirm=\{\(\) => onDiscardPendingSession\(session\)\}/);
  assert.match(helpersSource, /if \(s\.submissionPending && s\.id\.startsWith\("new:"\)\) return;/);
  assert.match(helpersSource, /if \(isCodexEngine \|\| s\.submissionPending \|\| s\.id === selectedSessionIdRef\.current\) select\(\);/);
});

test("Odoo addon session rows keep batch checkboxes beside the content flow", () => {
  const rowLayout = enhancementStyles.match(/\.pi-enh-session-row-host\[data-pi-enh-has-odoo-addons="true"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  const addonLayout = enhancementStyles.match(/^[ \t]*\.pi-enh-session-odoo-addons[ \t]*\{([^}]*)\}/m)?.[1] ?? "";
  const mainContent = sessionItemSource.match(/<div style=\{\{ flex: 1, minWidth: 0 \}\}>([\s\S]*?)<\/div>\s*<\/>/)?.[1] ?? "";

  assert.equal(rowLayout, "", "no legacy Odoo row override may compete with native flex layout");
  assert.match(sessionItemSource, /data-pi-native-session-odoo-addons="true"/);
  assert.match(sessionItemSource, /display: "flex"/);
  assert.match(addonLayout, /width:\s*100%/);
  assert.match(source, /<div style=\{\{ flex: 1, minWidth: 0 \}\}>/);
  assert.match(mainContent, /<div className="pi-enh-session-odoo-addons">/);
});

test("hides subagent rows and aggregates their state into the main session row", () => {
  assert.match(source, /processEnhancementSessionGroups\(listSessionFamilies\(filteredSessions\)\)/);
  assert.match(source, /processEnhancementSessionGroups\(listSessionFamilies\(recentCrossProjectSessions\)\)/);
  assert.match(source, /groupWorkgroupSidebarFamilies\(sorted, workgroups, collapsedWorkgroups\)/);
  assert.match(source, /familySessions, \.\.\.hiddenMembers\]\.some\(\(session\) => session\.id === selectedSessionId\)/);
  assert.match(source, /familySessions, \.\.\.hiddenMembers\]\.some\(\(session\) => runningSessionIds\.has\(session\.id\)\)/);
  assert.match(source, /const childSessions = \[child\.root, \.\.\.child\.subagents\]/);
  assert.doesNotMatch(source, /function SessionTreeItem/);
});

test("removes disabled worktree placeholder guide while preserving interactive switcher and state", () => {
  assert.doesNotMatch(source, /inactiveWorktreeSelector/);
  assert.doesNotMatch(source, /worktreeGuide/);
  assert.doesNotMatch(source, /worktreeLoadingCwd/);
  assert.doesNotMatch(source, /sidebar\.openRepoRoot/);
  assert.doesNotMatch(source, /sidebar\.gitRepoRootOnly/);
  assert.match(source, /const showWorktreeSwitcher = Boolean\(/);
  assert.match(source, /const \[worktreeState, setWorktreeState\] = useState<WorktreeState \| null>\(null\);/);
  assert.match(source, /fetch\(`\/api\/worktrees\?cwd=\$\{encodeURIComponent\(selectedCwd\)\}&engine=\$\{executionEngine\}/);
  assert.match(source, /!sessionSearchOpen && showWorktreeSwitcher && \(\(\) => \{/);
});

test("lazy-loads non-initial sidebar panels and native quote annotations with ssr disabled", async () => {
  const rowMenuSrc = await readFile(new URL("./SessionRowMenu.tsx", import.meta.url), "utf8");
  for (const mod of ["../FileExplorer", "./DirectoryPicker", "./SessionSearch", "./SessionRowMenu", "@/components/CodexRestoreAction", "@/components/CodexReconcileAction", "./NativeQuoteAnnotations"]) {
    assert.match(source, new RegExp("dynamic\\([\\s\\S]*?import\\(\"" + mod.replace(/\./g, "\\.").replace(/\//g, "\\/") + "\"\\)[\\s\\S]*?\\{ ssr: false \\}"));
  }
  assert.match(source, /\(sessionSearchOpen \|\| hasActiveSearchTagFilter\) && <SessionSearchTagFilter/);
  assert.match(source, /<NativeQuoteAnnotations sessionId=\{selectedSessionId\} \/>/);
  assert.match(rowMenuSrc, /dynamic\([\s\S]*?import\("@\/components\/CodexRestoreAction"\)[\s\S]*?\{ ssr: false \}/);
  assert.match(rowMenuSrc, /dynamic\([\s\S]*?import\("@\/components\/CodexReconcileAction"\)[\s\S]*?\{ ssr: false \}/);
});

test("owns dblclick inline rename with mobile touch guard, Ctrl/Cmd+Z restore, and empty-submit guard", () => {
  assert.match(source, /function isMobileSessionRenameDisabled/);
  assert.match(sessionItemSource, /isMobileSessionRenameDisabled\(/);
  assert.match(sessionItemSource, /onDoubleClick=\{/);
  assert.match(sessionItemSource, /if \(renameValue !== title\)/);
  assert.match(sessionItemSource, /if \(!renameValue\.trim\(\)\) \{\s*cancelRename\(\);\s*return;\s*\}/);
});

test("integrates native-sidebar-watermarks sync and bridge in SessionSidebar", () => {
  assert.match(source, /from "@\/lib\/native-sidebar-watermarks"/);
  assert.match(source, /registerNativeWatermarksBridge\(\)/);
  assert.match(source, /recordSessionReadWatermark\(/);
  assert.match(source, /recordSessionManualUnread\(/);
  assert.match(source, /persistReadWatermarksToServer\(\)/);
  assert.match(source, /syncManifestReadWatermarks\(\)/);
});

test("D3 mobile touch targets, search input sizing, and theme contrast tokens stay enforced", () => {
  assert.match(source, /min-h-\[29px\]/);
  assert.match(globalStyles, /@media \(pointer: coarse\), \(max-width: 768px\)[\s\S]*?\.pi-pending-discard-btn\.is-icon::before[\s\S]*?min-height: 36px;/);
  assert.match(globalStyles, /\.pi-native-session-batch-checkbox::before[\s\S]*?min-height: 36px;/);
  assert.match(globalStyles, /@media \(max-width: 640px\), \(pointer: coarse\)[\s\S]*?#session-search-input[\s\S]*?min-height: 36px;/);
  assert.match(enhancementStyles, /mark\.pi-enh-search-highlight\s*\{[\s\S]*?color: #713f12 !important;/);
  assert.match(enhancementStyles, /html\.dark mark\.pi-enh-search-highlight\s*\{[\s\S]*?color: #fef08a !important;/);
});

test("sidebar session rows hide verbose message count and Antigravity badge per UX simplification", () => {
  assert.doesNotMatch(sessionItemSource, /pi-enh-session-msg-count|sidebar\.messagesCount|data-pi-native-acp-badge/);
});

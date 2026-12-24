import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const draftStore = await jiti.import("@/lib/draft-store.ts");
const {
  buildNewSessionDraftKey,
  engineOfNewSessionDraftKey,
  parkedNewSessionDraftKey,
} = await jiti.import("./app-shell/app-shell-helpers.ts");
const { createImperativeComposerHelpers } = await jiti.import("./chat-input/chatInputImperativeOps.ts");
const { ComposerEngineDraftCopyButton } = await jiti.import("./chat-window/ComposerEngineDraftCopyButton.tsx");

const appShellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const chatAreaSource = await readFile(new URL("./app-shell/AppShellChatWindowArea.tsx", import.meta.url), "utf8");
const engineHookSource = await readFile(new URL("./app-shell/useAppShellExecutionEngine.ts", import.meta.url), "utf8");
const chatWindowSource = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const composerCss = await readFile(new URL("../app/composer.css", import.meta.url), "utf8");

test("ChatWindow wires ComposerEngineDraftCopyButton next to the folder picker and composer.css aligns button heights", () => {
  assert.match(chatAreaSource, /onSelectProjectCwd=\{handleSelectNewSessionProjectCwd \?\? handleCwdChange\}/);
  assert.match(chatWindowSource, /data-pi-composer-project-picker="true"[\s\S]*<ComposerEngineDraftCopyButton/);
  assert.match(composerCss, /\.chat-new-session-context-bar\s*\{[^}]*display:\s*inline-flex;[^}]*gap:\s*1px;[^}]*height:\s*26px;/);
  assert.match(composerCss, /\.chat-new-session-context-chip\s*\{[^}]*height:\s*22px;[^}]*border:\s*0;/);
  assert.match(composerCss, /\.chat-new-session-context-chip\[data-pi-composer-copy-from-engine="true"\]/);
  assert.match(composerCss, /\.chat-new-session-copy-trigger\s*\{[^}]*height:\s*22px;/);
  assert.match(composerCss, /\.chat-new-session-context-chip\.is-interactive \.model-selector > button\s*\{[^}]*height:\s*22px;/);
});

test("handleSelectNewSessionProjectCwd switches folder in-place without remounting, restoring old sessions, or changing draftKey", () => {
  const start = appShellSource.indexOf("  const handleSelectNewSessionProjectCwd = useCallback");
  const end = appShellSource.indexOf("  const handleCwdChange = useCallback", start);
  assert.ok(start !== -1 && end > start, "handleSelectNewSessionProjectCwd block not found");
  const replacedUrls = [];
  let workspaceRestores = 0;
  let sessionRemounts = 0;
  const context = vm.createContext({
    useCallback: (fn) => fn,
    selectedSessionIdRef: { current: null },
    selectedSession: null,
    activeProjectKeyRef: { current: "/workspace/a" },
    activeCwdRef: { current: "/workspace/a" },
    newSessionCwdRef: { current: "/workspace/a" },
    executionEngineRef: { current: "pi" },
    selectedCodexConnectionIdRef: { current: null },
    invalidateWorkspaceRestore() { workspaceRestores += 1; },
    advanceNavigationIntent() { return 1; },
    setActiveCwd(v) { context.activeCwd = v; },
    setNewSessionCwd(v) { context.newSessionCwd = v; },
    setSessionKey() { sessionRemounts += 1; },
    restoreWorkspaceContext() { workspaceRestores += 99; },
    newSessionUrl: (cwd, engine) => `?engine=${engine}&cwd=${encodeURIComponent(cwd)}`,
    connectionQuery: () => "",
    replaceSessionUrl: (u) => replacedUrls.push(u),
  });
  vm.runInContext(
    stripTypeScriptTypes(`${appShellSource.slice(start, end)}\nglobalThis.selectProject = handleSelectNewSessionProjectCwd;`),
    context,
  );

  const draftId = "draft-123";
  const draftKeyBefore = buildNewSessionDraftKey(draftId, "pi");
  draftStore.clearDraft(draftKeyBefore);
  draftStore.setDraft(draftKeyBefore, {
    value: "保持输入不变",
    images: [{ data: "AQID", mimeType: "image/png" }],
  });

  context.selectProject("/workspace/b", "/workspace/b", "/workspace/b");

  assert.equal(context.newSessionCwd, "/workspace/b");
  assert.equal(context.activeCwd, "/workspace/b");
  assert.equal(sessionRemounts, 0, "must not increment sessionKey / remount ChatWindow");
  assert.equal(workspaceRestores, 1, "only invalidates pending restore, never calls restoreWorkspaceContext");
  assert.deepEqual(replacedUrls, ["?engine=pi&cwd=%2Fworkspace%2Fb"]);
  const draftKeyAfter = buildNewSessionDraftKey(draftId, "pi");
  assert.equal(draftKeyAfter, draftKeyBefore);
  assert.deepEqual(draftStore.getDraft(draftKeyAfter), {
    value: "保持输入不变",
    images: [{ data: "AQID", mimeType: "image/png" }],
  });
  draftStore.clearDraft(draftKeyBefore);
});

test("switching execution engines isolates drafts per engine and preserves outgoing engine draft for copying", () => {
  const applyStart = engineHookSource.indexOf("  const applyExecutionEngine = useCallback");
  const applyEnd = engineHookSource.indexOf("  useEffect(() => {\n    const handleExecutionEngineChange", applyStart);
  const newStart = appShellSource.indexOf("  const handleNewSession = useCallback");
  const newEnd = appShellSource.indexOf("  // Global keyboard shortcuts", newStart);
  assert.ok(applyStart !== -1 && applyEnd > applyStart, "applyExecutionEngine block not found");
  assert.ok(newStart !== -1 && newEnd > newStart, "handleNewSession block not found");

  const piKey = buildNewSessionDraftKey("tab-1", "pi");
  const codexParked = parkedNewSessionDraftKey("/workspace/work", "codex");
  const piParked = parkedNewSessionDraftKey("/workspace/work", "pi");
  draftStore.clearDraft(piKey);
  draftStore.clearDraft(piParked);
  draftStore.clearDraft(codexParked);

  draftStore.setDraft(piKey, {
    value: "Pi 专用内容",
    images: [{ data: "AQID", mimeType: "image/png" }],
    references: [{ id: "ref-1", title: "参考会话" }],
  });

  const context = vm.createContext({
    ...draftStore,
    buildNewSessionDraftKey,
    engineOfNewSessionDraftKey,
    parkedNewSessionDraftKey,
    resolveExecutionEngine: (_p, cur) => cur,
    crypto: globalThis.crypto,
    useCallback: (fn) => fn,
    noteSessionNavigation() {},
    advanceNavigationIntent() { return 1; },
    invalidateWorkspaceRestore() {},
    replaceSessionUrl() {},
    newSessionUrl: (c, e) => `?engine=${e}&cwd=${encodeURIComponent(c)}`,
    connectionQuery: () => "",
    executionEngineRef: { current: "pi" },
    codexNativeModeRef: { current: true },
    codexProjectsRef: { current: [] },
    codexCwdRef: { current: null },
    lastPiCwdRef: { current: "/workspace/work" },
    activeCwdRef: { current: "/workspace/work" },
    selectedSessionCwdRef: { current: null },
    selectedSessionIdRef: { current: null },
    newSessionCwdRef: { current: "/workspace/work" },
    selectedCodexConnectionIdRef: { current: null },
    activeNewSessionDraftKeyRef: { current: piKey },
    chatInputRef: { current: { persistDraftNow: () => true } },
    isMobileRef: { current: false },
    setExecutionEngine(v) { context.executionEngine = v; },
    setExecutionEngineReady() {},
    setNewSessionDraftId(v) { context.newSessionDraftId = v; },
    setSelectedSession(v) { context.selectedSession = v; },
    setNewSessionCwd(v) { context.newSessionCwd = v; },
    setSessionKey(fn) { context.sessionKey = typeof fn === "function" ? fn(context.sessionKey ?? 0) : fn; },
    setBranchTree() {},
    setBranchActiveLeafId() {},
    setBranchSwitchLocked() {},
    setActiveTopPanel() {},
    setSidebarOpen() {},
    setRefreshKey() {},
    newSessionRef: { current: null },
    readStoredEngineCwd: () => null,
    writeStoredEngineCwd() {},
    isWindowsDrivePath: () => false,
    acpRemoteRef: { current: false },
    acpActiveProfileIdRef: { current: null },
    acpDefaultCwdRef: { current: null },
    lastAcpCwdRef: { current: null },
    lastAcpCwdByProfileRef: { current: {} },
    recordEngineComposerOwner() {},
    rekeyDraft: draftStore.rekeyDraft ?? (() => {}),
    persistDraftNow: draftStore.persistDraftNow ?? (() => {}),
    setSearchTarget() {},
    setInitialSessionRestored() {},
    applyExecutionEngineRef: { current: null },
  });

  vm.runInContext(
    stripTypeScriptTypes(
      `${appShellSource.slice(newStart, newEnd)}\n${engineHookSource.slice(applyStart, applyEnd)}\nnewSessionRef.current = handleNewSession;\nglobalThis.applyExecutionEngine = applyExecutionEngine;`,
    ),
    context,
  );

  context.applyExecutionEngine("codex", null, true);

  const codexActiveKey = context.activeNewSessionDraftKeyRef.current;
  assert.ok(codexActiveKey.startsWith("new:engine:codex:"), `unexpected codex draft key: ${codexActiveKey}`);
  assert.equal(draftStore.getDraft(codexActiveKey), null, "Codex composer must start empty instead of inheriting Pi draft");

  const piRestoredForCopy = draftStore.getLatestDraftForEngine("pi");
  assert.deepEqual(piRestoredForCopy?.draft, {
    value: "Pi 专用内容",
    images: [{ data: "AQID", mimeType: "image/png" }],
    references: [{ id: "ref-1", title: "参考会话" }],
  });

  draftStore.clearDraft(piParked);
  draftStore.clearDraft(codexActiveKey);
});

test("mergeExternalDraft copies text, images, files, and references without duplicating existing ones", () => {
  let currentValue = "已有文本";
  let currentImages = [{ data: "AQID", mimeType: "image/png", previewUrl: "data:image/png;base64,AQID" }];
  let currentFiles = [{ id: "file-1", name: "a.ts", size: 10, type: "text/plain", status: "ready" }];
  let currentReferences = [{ id: "ref-1", title: "旧引用" }];
  const draftKey = "new:engine:codex:merge-test";
  draftStore.clearDraft(draftKey);

  const valueRef = { current: currentValue };
  const attachedImagesRef = { current: currentImages };
  const attachedFilesRef = { current: currentFiles };
  const attachedReferencesRef = { current: currentReferences };
  const draftKeyRef = { current: draftKey };

  const ops = createImperativeComposerHelpers({
    textareaRef: { current: null },
    valueRef,
    value: currentValue,
    draftKeyRef,
    attachedImagesRef,
    attachedFilesRef,
    attachedReferencesRef,
    buildCurrentDraft: (overrides = {}) => ({
      value: valueRef.current,
      images: attachedImagesRef.current.map(({ data, mimeType }) => ({ data, mimeType })),
      files: attachedFilesRef.current,
      references: attachedReferencesRef.current,
      ...overrides,
    }),
    pendingImageCountRef: { current: 0 },
    draftHydrationPromiseRef: { current: Promise.resolve() },
    pendingImageOwnersRef: { current: new Set() },
    pendingImagesForOwner: () => 0,
    setValue: (v) => { currentValue = typeof v === "function" ? v(currentValue) : v; },
    setAtQuery() {},
    setHistoryMenuOpen() {},
    setAttachedImages: (v) => { currentImages = typeof v === "function" ? v(currentImages) : v; },
    setAttachedFiles: (v) => { currentFiles = typeof v === "function" ? v(currentFiles) : v; },
    setAttachedReferences: (v) => { currentReferences = typeof v === "function" ? v(currentReferences) : v; },
    consumeDocumentFiles() {},
    processImageFiles: async () => true,
  });

  const externalDraft = {
    value: "来自 Pi 的指令",
    images: [
      { data: "AQID", mimeType: "image/png" }, // duplicate should be skipped
      { data: "BAUG", mimeType: "image/png" }, // new image should be added
    ],
    files: [
      { id: "file-1", name: "a.ts", size: 10, type: "text/plain", status: "ready" },
      { id: "file-2", name: "b.ts", size: 20, type: "text/plain", status: "uploaded", serverRelativePath: "b.ts" },
    ],
    references: [
      { id: "ref-1", title: "旧引用" },
      { id: "ref-2", title: "Pi 引用" },
    ],
  };

  assert.equal(ops.mergeExternalDraft(externalDraft), true);
  assert.equal(currentValue, "已有文本\n\n来自 Pi 的指令");
  assert.equal(currentImages.length, 2);
  assert.deepEqual(currentImages.map((i) => i.data), ["AQID", "BAUG"]);
  assert.deepEqual(currentFiles.map((f) => f.id), ["file-1", "file-2"]);
  assert.deepEqual(currentReferences.map((r) => r.id), ["ref-1", "ref-2"]);

  // Second click with exact same external draft must be a no-op
  assert.equal(ops.mergeExternalDraft(externalDraft), false);
  assert.equal(currentImages.length, 2);

  draftStore.clearDraft(draftKey);
});

test("ComposerEngineDraftCopyButton stays hidden when other engines have no draft input", () => {
  const html = renderToStaticMarkup(
    React.createElement(ComposerEngineDraftCopyButton, {
      currentEngine: "pi",
      onCopyDraft: () => false,
    }),
  );
  assert.equal(html, "");
});

test("useSessionSidebarProjects updates lastNotifiedProjectRef when syncing selectedCwdProp so in-place folder switch never echoes back to handleCwdChange", async () => {
  const sidebarProjectsSrc = await readFile(new URL("./session-sidebar/useSessionSidebarProjects.ts", import.meta.url), "utf8");
  assert.match(
    sidebarProjectsSrc,
    /selectedCwdProp !== lastSyncedCwdPropRef\.current[\s\S]*?lastNotifiedProjectRef\.current\s*=\s*\{\s*cwd:\s*selectedCwdProp/,
  );
});

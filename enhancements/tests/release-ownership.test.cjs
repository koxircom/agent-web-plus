"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { checkReleaseOwnership } = require("../check-release-ownership.cjs");

function fixture() {
  const retiredFiles = [
    "01-bootstrap-and-core-state.js",
    "05-composer-and-input-workflow.js",
    "06-chat-view-and-tool-cards.js",
    "07-kernel-scheduler-and-observers.js",
  ];
  const retiredLine = "// Retired in v1.22.0\n";

  return {
    appShell: `formatBrowserTabTitle(browserTabAppearance); document.title = customBrowserTabTitle; document.title = requestedBase; window.addEventListener("pi-enh-title-change", syncWindowTitle); window.removeEventListener("pi-enh-title-change", syncWindowTitle);`,
    sidebarBridge: `function registerEnhancementOpenSettings() {}`,
    tabFaviconHook: `mountTabFavicon(engine, document, window, logoColor); deriveNativeTabStatus(envelope, engine, activeCwd, selectedSessionId); icon.dispose();`,
    tabFavicon: `export function buildTabFaviconSvg() { return "data-status-ring data-completed-dot"; } export function mountTabFavicon() {}`,
    tabStatus: `workspaceKeyOf(row);`,
    module01: retiredLine,
    module02: retiredLine,
    module03: retiredLine,
    module04: retiredLine,
    module05: retiredLine,
    module06: retiredLine,
    module07: retiredLine,
    module08: retiredLine,
    rtIndex: `export async function bootNativeEnhancementsRuntime() { return true; }`,
    rtCore: `const viewerFileContentCache = new Map();`,
    rtRegistry: `
      win.__PI_ENH_GET_SESSION_TAGS__ = getSessionTags;
      export function createSessionModelStore() {} const sessionModelStore = createSessionModelStore();
      function recordSessionModelMetadataFromPayload() {}
      window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
      window.dispatchEvent(new Event("pi:excel-sheet-preview-preferences-change"));
      function projectStatusNativeListener() {}
      win.addEventListener("pi-web-project-status", projectStatusNativeListener);
      const x = { __PI_ENH_GET_PROJECT_ACTIVITY__: getProjectActivity };
    `,
    rtSession: `async function wrapSessionHistoryOrderGuard() {}`,
    rtComposer: `
      ctx.fn.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__;
      ctx.fn.findComposerTextarea = () => doc?.querySelector?.("textarea.chat-input-textarea") || doc?.querySelector?.("textarea");
      syncMinimapEnhancements = () => {
        win.dispatchEvent(new CustomEvent("pi:minimap-preferences-change"));
      };
      win.__PI_ENH_OPEN_MINIMAP__(0.5);
      function handleUniversalCrossPlatformFileFetch() {}
      export function isEditorLocalTextOrNodeMutation(m: any) {
        const insideTextarea = Boolean(targetEl.closest("textarea.chat-input-textarea"));
        if (targetEl.closest('[role="dialog"], [role="menu"]')) return false;
      }
      if (isEditorLocalTextOrNodeMutation(m)) continue;
      const ALL_SYNC_STEPS = [];
    `,
    rtSettings: `function cleanupIndependentSettings() {}`,
    sessionHook: `const deadline = createSessionLoadDeadline(options?.signal); deadline.dispose();`,
    sessionDeadline: `const signal = AbortSignal.any([callerSignal, timeout.signal]);`,
    markdownBody: `return isCompleteSvgCode(code) ? <SvgCodeBlock /> : null;`,
    svgCodeBlock: `<div data-pi-native-svg-code="true" />; URL.revokeObjectURL(url);`,
    statusBar: `const showCollapsedTitle = Boolean(enabled); <div className="pi-enh-collapsed-session-title-badge" />`,
    composerCss: `.extension-status-shelf.has-collapsed-title { min-height: 40px; }`,
    fileViewer: `displayModes.map(mode => updateDisplayMode(mode)); <ExcelSheetPreview downloadUrl={getFileApiUrl(filePath, "download", sourceSessionId, undefined, executionEngine, connectionId)} />;`,
    excelPreview: `new AbortController(); const requestGenerationRef = {};`,
    sessionModelLabel: `<span data-pi-native-session-model="true" />; window.__PI_ENH_SESSION_MODEL_STORE__;`,
    chatWindow: `computeUserTurnNumbers(input); <MessageView turnNumber={showTurnNumber ? num : undefined} />;`,
    messageView: `<span className="pi-enh-turn-number-badge" />;`,
    userMessageView: "",
    messageDiffRenderers: "",
    messageToolBlocks: "",
    messageHelpers: "",
    turnNumber: `function computeUserTurnNumbers({hasEarlierMessages}) {}`,
    sidebar: `<div data-pi-native-project-status="true" data-pi-native-session-odoo-addons="true"><div className="pi-enh-session-tags-row" /><SessionModelLabel sessionId={session.id} /></div>`,
    chatInput: `
      window.__PI_ENH_PREPARE_COMPOSER_SUBMISSION__;
      window.addEventListener("pi-enh-composer-submission-state-change", refresh);
      <input
        ref={imageFileInputRef}
        type="file"
        accept="image/*,video/*"
        data-pi-media-picker="true"
      />
      <input
        ref={documentFileInputRef}
        type="file"
        data-pi-document-picker="true"
      />
      <div data-pi-native-composer-layout="true">
        <textarea ref={textareaRef} className="chat-input-textarea" value={value} />
      </div>
    `,
    settingsPanel: `
      const enabledExtensions = LEGACY_SETTINGS_EXTENSIONS.filter((ext) => isExtensionEnabled(ext));
      const nativeSections = [
        { id: "general" }, { id: "browser-tab" }, { id: "help" }, { id: "notifications" }, { id: "models" }, { id: "skills" },
        { id: "agents" }, { id: "plugins" }, { id: "mcp" }, { id: "execution-engine" }, { id: "collaboration" }, { id: "tags" },
      ];
      const sections = useMemo(() => {
        return [ ...nativeSections, ...enabledExtensions.map((ext) => ({ id: ext.id })) ];
      }, [nativeSections, enabledExtensions]);
      return <div role="dialog" />;
    `,
    chatMinimap: `
      if (!visible) return (
        <div data-minimap-native-owner="true" aria-hidden="true" />
      );
      return <div data-minimap-native-owner="true" />;
    `,
    brand: `
      return <svg><text data-pi-brand-part="wordmark">
        <tspan>Agent Web </tspan><tspan>Plus</tspan>
      </text></svg>;
      return <svg />;
    `,
    builder: `
      const MODULE_SPECS = [
        ${retiredFiles.map((file) => `{ "file": "${file}" }`).join(",\n        ")}
      ];
      function syncFile(targetPath, expectedContent) {
        fs.writeFileSync(targetPath, expectedContent, "utf8");
      }
      function inspectRetiredModules() {}
      function prunePublicAssets() {}
      const manifest = { retired: true, runtimeMode: "native-ts", runtimeAsset: null };
      if (readManifest.retired !== true || readManifest.runtimeAsset !== null) throw new Error();
    `,
  };
}

function failingCheck(report, id) {
  assert.equal(report.ok, false, "fixture 应触发发布门禁失败");
  assert.ok(report.checks.some((check) => check.id === id && !check.ok), `应报告 ${id}`);
}

test("接受原生 React ownership 与确定性 bundle fixture", () => {
  const report = checkReleaseOwnership(fixture());
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((check) => !check.ok), null, 2));
});

test("浏览器标题拒绝旧增强写入、setter 劫持与原生桥退役", () => {
  for (const [moduleName, code] of [
    ["module01", 'Object.defineProperty(document, "title", {})'],
    ["module02", 'document.title = "wrong"'],
    ["module04", 'window.__PI_ENH_COMPOSE_WINDOW_TITLE__ = fn'],
    ["module08", "document['title'] = 'wrong'"],
  ]) {
    const f = fixture(); f[moduleName] += `\n${code}`;
    failingCheck(checkReleaseOwnership(f), "native-browser-tab-title-owner");
  }
  const f = fixture(); f.appShell = f.appShell.replace("document.title = requestedBase", "");
  failingCheck(checkReleaseOwnership(f), "native-browser-tab-title-owner");
});

test("旧队列备份盲删及事件抢占不得重入", () => {
  for (const token of ["releaseRetainedPromptBackup", "handleQueueBackupDelegation", 'indexedDB.open("pi-web-prompt-submissions-v1"']) {
    const sources = fixture(); sources.module05 += `\n${token}`;
    failingCheck(checkReleaseOwnership(sources), "native-prompt-backup-owner");
  }
});

test("轮号只由原生消息持有，旧 DOM 重扫和清理不得重入", () => {
  for (const field of ["module02", "module06"]) {
    for (const token of ["syncAllTurnNumberBadges", "clearAllTurnNumberBadges", "__PI_ENH_SYNC_TURN_NUMBERS__", "__PI_ENH_CLEAR_TURN_NUMBERS__"]) {
      const sources = fixture(); sources[field] += `\n${token}`;
      failingCheck(checkReleaseOwnership(sources), "native-turn-number-owner");
    }
  }
  for (const field of ["chatWindow", "messageView", "turnNumber"]) {
    const sources = fixture(); sources[field] = "";
    failingCheck(checkReleaseOwnership(sources), "native-turn-number-owner");
  }
});

test("侧栏模型节点仅由原生会话行渲染，旧 DOM 增删与扫描不得重入", () => {
  for (const field of ["module02", "module04", "module06", "module07"]) {
    for (const token of ["syncSessionModelLabels", "renderSessionModelLabel", "removeSessionModelLabels", 'querySelector(".pi-enh-session-model-badge")?.remove']) {
      const sources = fixture(); sources[field] += `\n${token}`;
      failingCheck(checkReleaseOwnership(sources), "native-session-model-owner");
    }
  }
  for (const field of ["sidebar", "sessionModelLabel"]) {
    const sources = fixture(); sources[field] = "";
    failingCheck(checkReleaseOwnership(sources), "native-session-model-owner");
  }
});

test("Markdown 模式由原生文件抽屉持有且无冗余复制按钮，保留文件和表格桥", () => {
  for (const field of ["module01", "module02", "module06"]) {
    for (const legacy of ["syncMarkdownViewerMode", "decorateMarkdownModeSwitcher", "removeMarkdownViewerEnhancements", "userExplicitSourcePaths", "lastObsidianViewerPath", "pi-enh-md-mode-switch"]) {
      const sources = fixture(); sources[field] += `\n${legacy}`;
      failingCheck(checkReleaseOwnership(sources), "native-markdown-viewer-owner");
    }
  }
  for (const [field, token] of [["rtComposer", "handleUniversalCrossPlatformFileFetch"], ["rtRegistry", "pi:excel-sheet-preview-preferences-change"], ["fileViewer", "<ExcelSheetPreview"], ["fileViewer", 'getFileApiUrl(filePath, "download", sourceSessionId, undefined, executionEngine, connectionId)'], ["excelPreview", "new AbortController()"], ["excelPreview", "requestGenerationRef"]]) {
    const sources = fixture(); sources[field] = sources[field].replace(token, "missing");
    failingCheck(checkReleaseOwnership(sources), "native-markdown-viewer-owner");
  }
  const oldExcel = fixture(); oldExcel.module06 += " function syncExcelViewerMode() {}";
  failingCheck(checkReleaseOwnership(oldExcel), "native-markdown-viewer-owner");
  const sources = fixture(); sources.fileViewer = "";
  failingCheck(checkReleaseOwnership(sources), "native-markdown-viewer-owner");
  const extraCopy = fixture(); extraCopy.fileViewer += " copyMarkdownSource";
  failingCheck(checkReleaseOwnership(extraCopy), "native-markdown-viewer-owner");
});

test("折叠标题只由原生状态栏持有，旧 DOM 修改和调度不得重入", () => {
  for (const field of ["module02", "module05", "module06"]) {
    for (const legacy of ["syncCollapsedSessionTitleBadge", "removeCollapsedSessionTitleBadge", "ensureCollapsedSessionTitleStyles", "__PI_ENH_SYNC_COLLAPSED_SESSION_TITLE__", "data-pi-collapsed-title-active"]) {
      const sources = fixture(); sources[field] += `\n${legacy}`;
      failingCheck(checkReleaseOwnership(sources), "native-collapsed-title-owner");
    }
  }
  for (const field of ["statusBar", "composerCss"]) {
    const sources = fixture(); sources[field] = "";
    failingCheck(checkReleaseOwnership(sources), "native-collapsed-title-owner");
  }
});

test("SVG 预览只由原生代码块持有，旧 pre 后置替换不得重入", () => {
  for (const legacy of ["function syncSvgCodeBlockPreviews() {}", "fn: syncSvgCodeBlockPreviews", "data-pi-enh-svg-rendered", "pi-enh-svg-preview-card"]) {
    const sources = fixture(); sources.module06 += `\n${legacy}`;
    failingCheck(checkReleaseOwnership(sources), "native-svg-code-owner");
  }
  for (const field of ["markdownBody", "svgCodeBlock"]) {
    const sources = fixture(); sources[field] = "";
    failingCheck(checkReleaseOwnership(sources), "native-svg-code-owner");
  }
  const unsafe = fixture(); unsafe.svgCodeBlock += "dangerouslySetInnerHTML";
  failingCheck(checkReleaseOwnership(unsafe), "native-svg-code-owner");
});

test("会话读取守卫保留历史顺序保护并拒绝恢复错误和加载DOM看门狗", () => {
  for (const legacy of ["Anti-Loading-Stuck Watchdog", "stuckDetectCount", "Detected stale error screen on DOM", "Detected session loading stuck"]) {
    const sources = fixture(); sources.module03 += `\n${legacy}`;
    failingCheck(checkReleaseOwnership(sources), "native-history-load-owner");
  }
  for (const field of ["sessionHook", "sessionDeadline", "rtSession"]) {
    const sources = fixture(); sources[field] = "";
    failingCheck(checkReleaseOwnership(sources), "native-history-load-owner");
  }
});

test("拒绝继承快照重新引入标签/Odoo DOM渲染和坐标补偿", () => {
  for (const name of ["syncSessionTagsRow", "syncSessionOdooAddonsRow", "applyInstantVirtualListLayout"]) {
    const sources = fixture();
    sources.module02 += `\nfunction ${name}() { row.style.height = "1px"; }`;
    failingCheck(checkReleaseOwnership(sources), "native-row-decorations");
  }
  const missingReader = fixture();
  missingReader.rtRegistry = missingReader.rtRegistry.replace("win.__PI_ENH_GET_SESSION_TAGS__ = getSessionTags;", "");
  failingCheck(checkReleaseOwnership(missingReader), "native-row-decorations");
  const source = fixture();
  source.rtComposer += "\nif (hasSessionTagContentChange) syncSessionTags();";
  failingCheck(checkReleaseOwnership(source), "native-row-decorations");
});

test("发现新增的第二个 React 可编辑表面", () => {
  const sources = fixture();
  sources.chatInput = sources.chatInput.replace(
    "</div>",
    '</div><div contentEditable={true} role="textbox" />',
  );
  failingCheck(checkReleaseOwnership(sources), "composer-native-single");
});

test("发现文件入口缺少所有权标记 (missingmarker)", () => {
  const sourcesMedia = fixture();
  sourcesMedia.chatInput = sourcesMedia.chatInput.replace('data-pi-media-picker="true"', "");
  failingCheck(checkReleaseOwnership(sourcesMedia), "composer-native-single");

  const sourcesDoc = fixture();
  sourcesDoc.chatInput = sourcesDoc.chatInput.replace('data-pi-document-picker="true"', "");
  failingCheck(checkReleaseOwnership(sourcesDoc), "composer-native-single");
});

test("发现文件入口使用错误引用 (wrongref)", () => {
  const sourcesMedia = fixture();
  sourcesMedia.chatInput = sourcesMedia.chatInput.replace("ref={imageFileInputRef}", "ref={wrongFileInputRef}");
  failingCheck(checkReleaseOwnership(sourcesMedia), "composer-native-single");

  const sourcesDoc = fixture();
  sourcesDoc.chatInput = sourcesDoc.chatInput.replace("ref={documentFileInputRef}", "ref={wrongDocFileInputRef}");
  failingCheck(checkReleaseOwnership(sourcesDoc), "composer-native-single");
});

test("发现超过两独立入口的第三个 input (第三input)", () => {
  const sources = fixture();
  sources.chatInput += '\n<input type="file" ref={extraFileInputRef} data-pi-extra="true" />';
  failingCheck(checkReleaseOwnership(sources), "composer-native-single");
});

test("发现文件入口共享同一引用或配置 (sharedinput)", () => {
  const sources = fixture();
  sources.chatInput = sources.chatInput.replace("ref={documentFileInputRef}", "ref={imageFileInputRef}");
  failingCheck(checkReleaseOwnership(sources), "composer-native-single");
});

test("发现不受控的原生 textarea (uncontrolledtextarea)", () => {
  const sources = fixture();
  sources.chatInput = sources.chatInput.replace('value={value}', "");
  failingCheck(checkReleaseOwnership(sources), "composer-native-single");
});

test("发现 module05 注入第二个 contentEditable 编辑器", () => {
  const sources = fixture();
  sources.module05 += '\nconst editor = document.createElement("div"); editor.contentEditable = "true";';
  failingCheck(checkReleaseOwnership(sources), "composer-legacy-adapter");
});

test("发现原生设置 section 被移除", () => {
  const sources = fixture();
  sources.settingsPanel = sources.settingsPanel.replace('{ id: "models" }, ', "");
  failingCheck(checkReleaseOwnership(sources), "settings-single-navigation");
});

test("协作接力不能退回原生导航之外", () => {
  const sources = fixture();
  sources.settingsPanel = sources.settingsPanel.replace('{ id: "collaboration" },', "");
  failingCheck(checkReleaseOwnership(sources), "settings-single-navigation");
});

test("发现设置面板新增第二个对话框叠层", () => {
  const sources = fixture();
  sources.settingsPanel += '<div role="dialog" />';
  failingCheck(checkReleaseOwnership(sources), "settings-single-navigation");
});

test("发现 minimap 隐藏加载占位失去所有权标记", () => {
  const sources = fixture();
  sources.chatMinimap = sources.chatMinimap.replace(
    '<div data-minimap-native-owner="true" aria-hidden="true" />',
    '<div aria-hidden="true" />',
  );
  failingCheck(checkReleaseOwnership(sources), "minimap-native-owner-loading");
});

test("发现已退役的 legacy minimap 交互重新进入主包", () => {
  const sources = fixture();
  sources.module06 += "\nfunction attachMinimapInteractions() {}";
  failingCheck(checkReleaseOwnership(sources), "minimap-legacy-yield");
});

test("发现品牌字标改为图片叠层", () => {
  const sources = fixture();
  sources.brand += '<img src="/legacy-logo.png" />';
  failingCheck(checkReleaseOwnership(sources), "brand-inline-vector");
});

test("发现 bundle 构建从覆盖写改为追加写", () => {
  const sources = fixture();
  sources.builder = sources.builder.replace(
    'fs.writeFileSync(targetPath, expectedContent, "utf8");',
    'fs.appendFileSync(targetPath, expectedContent, "utf8");',
  );
  failingCheck(checkReleaseOwnership(sources), "bundle-deterministic-overwrite");
});


test("拒绝旧捕获提交桥重新进入主包", () => {
  const sources=fixture(); sources.module04 += "\nfunction installAnnotationSendBridge() {}";
  failingCheck(checkReleaseOwnership(sources),"composer-native-submission-owner");
});
test("拒绝增强改写原生按钮 disabled 或调用私有 React props", () => {
  for(const extra of ["\nfunction replaceButtonSendText(button) {\n  button.disabled = false;\n}","\ngetReactProps(sendButton).onClick();"]){
    const sources=fixture();sources.module05+=extra;
    failingCheck(checkReleaseOwnership(sources),"composer-native-submission-owner");
  }
});

test("拒绝调度器继续调用已退役的附件按钮覆盖函数", () => {
  const sources=fixture();sources.module07+="\nsyncComposerAttachmentSendability(card, textarea);";
  failingCheck(checkReleaseOwnership(sources),"composer-native-submission-owner");
});

test("拒绝旧状态轮询和 React 状态节点改写重入", () => {
  for (const old of ["decorateProjectStatusRows()", "syncProjectStatusDots()", "refreshPendingAskUserSessions()", "projectStatusNextPoll"]) {
    const sources = fixture(); sources.module04 += old;
    failingCheck(checkReleaseOwnership(sources), "native-project-status-owner");
  }
});

test("拒绝增强层重新持有图标或移除原生清理", () => {
  for (const key of ["module01", "module04", "module07", "module08"]) {
    const sources = fixture();
    sources[key] += "\nrefreshProjectStatusFavicon(null);";
    failingCheck(checkReleaseOwnership(sources), "native-browser-tab-favicon-owner");
  }
  const sources = fixture();
  sources.tabFaviconHook = sources.tabFaviconHook.replace("icon.dispose()", "void 0");
  failingCheck(checkReleaseOwnership(sources), "native-browser-tab-favicon-owner");
});

test("拒绝向已退役的 enhancements/modules/01..08 重新写入可执行代码", () => {
  const sources = fixture();
  sources.module01 += "\nconst stale = 1;";
  failingCheck(checkReleaseOwnership(sources), "legacy-modules-retired");
});

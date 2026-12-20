#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SOURCE_FILES = Object.freeze({
  chatInput: "components/ChatInput.tsx",
  settingsPanel: "components/SettingsPanel.tsx",
  chatMinimap: "components/ChatMinimap.tsx",
  brand: "components/PiWebBrand.tsx",
  sidebar: "components/SessionSidebar.tsx",
  appShell: "components/AppShell.tsx",
  sidebarBridge: "lib/enhancement-sidebar-bridge.ts",
  tabFaviconHook: "hooks/useTabFavicon.ts",
  tabFavicon: "lib/tab-favicon.ts",
  tabStatus: "lib/tab-status.ts",
  sessionHook: "hooks/useAgentSession.ts",
  sessionDeadline: "lib/session-load-deadline.ts",
  markdownBody: "components/MarkdownBody.tsx",
  svgCodeBlock: "components/SvgCodeBlock.tsx",
  statusBar: "components/ExtensionStatusBar.tsx",
  composerCss: "app/composer.css",
  fileViewer: "components/FileViewer.tsx",
  excelPreview: "components/ExcelSheetPreview.tsx",
  sessionModelLabel: "components/SessionModelLabel.tsx",
  chatWindow: "components/ChatWindow.tsx",
  messageView: "components/MessageView.tsx",
  userMessageView: "components/message/UserMessageView.tsx",
  messageDiffRenderers: "components/message/DiffRenderers.tsx",
  messageToolBlocks: "components/message/ToolAndExecutionBlocks.tsx",
  messageHelpers: "components/message/message-view-helpers.tsx",
  turnNumber: "lib/turn-number.ts",
  module01: "enhancements/modules/01-bootstrap-and-core-state.js",
  module02: "enhancements/modules/02-plugin-registry-and-settings-schema.js",
  module03: "enhancements/modules/03-session-cache-and-sync-engine.js",
  module04: "enhancements/modules/04-sidebar-and-session-management.js",
  module05: "enhancements/modules/05-composer-and-input-workflow.js",
  module06: "enhancements/modules/06-chat-view-and-tool-cards.js",
  module07: "enhancements/modules/07-kernel-scheduler-and-observers.js",
  module08: "enhancements/modules/08-settings-panels-and-lifecycle.js",
  rtIndex: "lib/enhancements-runtime/index.ts",
  rtCore: "lib/enhancements-runtime/core-lifecycle.ts",
  rtRegistry: "lib/enhancements-runtime/registry-and-sidebar.ts",
  rtSession: "lib/enhancements-runtime/session-and-cache.ts",
  rtComposer: "lib/enhancements-runtime/composer-and-chat.ts",
  rtSettings: "lib/enhancements-runtime/settings-bridge.ts",
  builder: "enhancements/build-pi-web-enhancements.cjs",
});

const NATIVE_SETTINGS_SECTIONS = Object.freeze([
  "general",
  "browser-tab",
  "help",
  "notifications",
  "models",
  "skills",
  "agents",
  "plugins",
  "mcp",
  "execution-engine",
  "collaboration",
  "tags",
]);

const BUNDLED_MODULES = Object.freeze([
  "01-bootstrap-and-core-state.js",
  "05-composer-and-input-workflow.js",
  "06-chat-view-and-tool-cards.js",
  "07-kernel-scheduler-and-observers.js",
]);

function countMatches(source, pattern) {
  return (source.match(pattern) || []).length;
}

function createCheck(id, name, ok, success, failure, files) {
  return {
    id,
    name,
    ok,
    message: ok ? success : failure,
    files,
  };
}

function nativeSettingsSectionIds(source) {
  const start = source.indexOf("const nativeSections");
  const end = source.indexOf("const sections = useMemo", start);
  if (start < 0 || end < 0) return null;
  const block = source.slice(start, end);
  return Array.from(block.matchAll(/\{\s*id:\s*["']([^"']+)["']/g), (match) => match[1]);
}

function functionBody(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) return null;
  const bodyStart = source.indexOf("{", start);
  if (bodyStart < 0) return null;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const indent = source.slice(lineStart, start);
  const bodyEnd = source.indexOf(`\n${indent}}`, bodyStart);
  if (bodyEnd < 0) return null;
  return source.slice(bodyStart + 1, bodyEnd);
}

function checkReleaseOwnership(sources) {
  const missing = Object.entries(SOURCE_FILES)
    .filter(([key]) => typeof sources?.[key] !== "string")
    .map(([, file]) => file);

  if (missing.length > 0) {
    return {
      ok: false,
      checks: [createCheck(
        "source-files-present",
        "检查输入文件",
        false,
        "检查所需源码文件齐全。",
        `缺少检查输入：${missing.join("、")}。`,
        missing,
      )],
    };
  }

  const chatInput = sources.chatInput;
  const sidebar = sources.sidebar;
  const module02 = sources.module02;
  const module03 = sources.module03;
  const sessionHook = sources.sessionHook;
  const sessionDeadline = sources.sessionDeadline;
  const markdownBody = sources.markdownBody;
  const svgCodeBlock = sources.svgCodeBlock;
  const statusBar = sources.statusBar;
  const composerCss = sources.composerCss;
  const fileViewer = sources.fileViewer;
  const excelPreview = sources.excelPreview;
  const sessionModelLabel = sources.sessionModelLabel;
  const chatWindow = sources.chatWindow;
  const messageView = [sources.messageView, sources.userMessageView, sources.messageDiffRenderers, sources.messageToolBlocks, sources.messageHelpers].join("\n");
  const turnNumber = sources.turnNumber;
  const module01 = sources.module01;
  const module04 = sources.module04;
  const module05 = sources.module05;
  const settings = sources.settingsPanel;
  const minimap = sources.chatMinimap;
  const module06 = sources.module06;
  const module07 = sources.module07;
  const module08 = sources.module08;
  const appShell = sources.appShell;
  const sidebarBridge = sources.sidebarBridge;
  const brand = sources.brand;
  const builder = sources.builder;
  const rtIndex = sources.rtIndex;
  const rtCore = sources.rtCore;
  const rtRegistry = sources.rtRegistry;
  const rtSession = sources.rtSession;
  const rtComposer = sources.rtComposer;
  const rtSettings = sources.rtSettings;
  const rtAll = [rtIndex, rtCore, rtRegistry, rtSession, rtComposer, rtSettings].join("\n");

  const textareaStart = chatInput.indexOf("<textarea");
  const textareaHead = textareaStart < 0 ? "" : chatInput.slice(textareaStart, textareaStart + 1800);

  const inputTags = Array.from(chatInput.matchAll(/<input\b[\s\S]*?(?:\/>|<\/input>)/g), (m) => m[0]);
  const hasExactTwoInputs =
    countMatches(chatInput, /<input\b/g) === 2 &&
    inputTags.length === 2;

  const isFileInput = (tag) => /\btype=["']file["']/.test(tag);
  const isMediaFileInput = (tag) =>
    isFileInput(tag) &&
    /\bref=\{imageFileInputRef\}/.test(tag) &&
    /\baccept=["']image\/\*,\s*video\/\*["']/.test(tag) &&
    /\bdata-pi-media-picker=["']true["']/.test(tag);
  const isDocFileInput = (tag) =>
    isFileInput(tag) &&
    /\bref=\{documentFileInputRef\}/.test(tag) &&
    /\bdata-pi-document-picker=["']true["']/.test(tag);

  const mediaInputMatches = inputTags.filter(isMediaFileInput);
  const docInputMatches = inputTags.filter(isDocFileInput);
  const dualFileInputsOk =
    hasExactTwoInputs &&
    mediaInputMatches.length === 1 &&
    docInputMatches.length === 1 &&
    mediaInputMatches[0] !== docInputMatches[0];

  const nativeComposerOk =
    countMatches(chatInput, /<textarea\b/g) === 1 &&
    dualFileInputsOk &&
    textareaHead.includes('className="chat-input-textarea"') &&
    textareaHead.includes("ref={textareaRef}") &&
    textareaHead.includes("value={value}") &&
    countMatches(chatInput, /data-pi-native-composer-layout="true"/g) === 1 &&
    !/\bcontentEditable\s*=/i.test(chatInput) &&
    !/\brole\s*=\s*["']textbox["']/i.test(chatInput);

  const composerFinderMatch = rtComposer.match(/ctx\.fn\.findComposerTextarea\s*=\s*\(\)\s*=>[\s\S]{0,300}?;/);
  const composerSelectors = composerFinderMatch
    ? Array.from(composerFinderMatch[0].matchAll(/querySelector\?\.\(\s*(["'])(.*?)\1\s*\)/g), (match) => match[2])
    : [];
  const alternateEditorPatterns = [
    /(?:^|[^\[])\bcontentEditable\s*=\s*(?:\{\s*true\s*\}|true|["']true["'])/i,
    /\.contentEditable\s*=\s*["']true["']/i,
    /\.setAttribute\(\s*["']contenteditable["']\s*,\s*["']true["']\s*\)/i,
    /\brole\s*=\s*["']textbox["']/i,
    /document\.createElement\(\s*["']textarea["']\s*\)/i,
  ];
  const composerAdapterOk =
    composerSelectors[0] === "textarea.chat-input-textarea" &&
    alternateEditorPatterns.every((pattern) => !pattern.test(rtComposer + module05));

  const nativeSubmissionOwnerOk =
    !/\bsyncComposerAttachmentSendability\s*\(/.test(rtAll + module05 + module07) &&
    chatInput.includes("__PI_ENH_PREPARE_COMPOSER_SUBMISSION__") &&
    chatInput.includes("pi-enh-composer-submission-state-change") &&
    rtComposer.includes("__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__") &&
    !/function (?:queueNativeComposerSubmission|invokeNativeComposerSubmit|installAnnotationSendBridge|handoffAnnotationsToNativeSend|syncAnnotationSendButtons)\(/.test(rtAll + module04 + module05) &&
    !/__reactProps|getReactProps\(/.test(rtAll + module05) &&
    ["function replaceButtonSendText(", "function restoreButtonSendText("].every((signature) => {
      const body = functionBody(rtAll + module05, signature);
      return body === null || !/\.disabled\s*=/.test(body);
    });

  const sectionIds = nativeSettingsSectionIds(settings);
  const settingsNavOk =
    sectionIds !== null &&
    JSON.stringify(sectionIds) === JSON.stringify(NATIVE_SETTINGS_SECTIONS) &&
    /LEGACY_SETTINGS_EXTENSIONS\.filter\(\(ext\)\s*=>\s*isExtensionEnabled\(ext\)\)/.test(settings) &&
    /return\s*\[\s*\.\.\.nativeSections(?:\.filter\([^\n]+\))?\s*,\s*\.\.\.enabledExtensions\.map\(\(ext\)\s*=>\s*\(\{/.test(settings) &&
    !/registerRenderer\(\s*["'](?:maintenance|notifications|tags)["']/.test((sources.rtSettings || "") + (sources.module08 || "")) &&
    countMatches(settings, /\brole="dialog"/g) === 1;

  const hiddenMinimapMarker = /if\s*\(\s*!visible\s*(?:&&\s*!overlay\s*)?\)\s*return\s*\(\s*<div[\s\S]{0,400}?data-minimap-native-owner="true"/.test(minimap);
  const minimapLoadingOwnerOk = hiddenMinimapMarker &&
    countMatches(minimap, /data-minimap-native-owner="true"/g) === 2;
  const adapter = functionBody(rtComposer, "const syncMinimapEnhancements = () =>") || functionBody(rtComposer, "syncMinimapEnhancements = () =>") || functionBody(rtComposer, "function syncMinimapEnhancements()");
  const minimapLegacyYieldOk = adapter !== null &&
    adapter.includes("pi:minimap-preferences-change") &&
    rtComposer.includes("win.__PI_ENH_OPEN_MINIMAP__") &&
    !/function (?:attachMinimapInteractions|ensureMinimapStyles|renderMinimapPreview|createMinimapMobileNavigator)\(/.test(rtComposer + module06);

  const mutationGate = functionBody(rtComposer, "export function isEditorLocalTextOrNodeMutation(m: any)");
  const schedulerScopeOk =
    mutationGate !== null &&
    mutationGate.includes('textarea.chat-input-textarea') &&
    mutationGate.includes('[role="dialog"]') &&
    mutationGate.includes('[role="menu"]') &&
    (rtComposer.includes("if (!m || isEditorLocalTextOrNodeMutation(m)) continue;") || rtComposer.includes("if (isEditorLocalTextOrNodeMutation(m)) continue;"));

  const wordmarkParts = /<tspan\b[^>]*>Agent Web <\/tspan>\s*<tspan\b[^>]*>Plus<\/tspan>/.test(brand);
  const inlineBrandOk =
    countMatches(brand, /<svg\b/g) === 2 &&
    /data-pi-brand-part="wordmark"/.test(brand) &&
    wordmarkParts &&
    !/<(?:img|image)\b/i.test(brand);

  const moduleEntriesInBuilder = Array.from(builder.matchAll(/"file":\s*["']([^"']+)["']/g), (match) => match[1]);
  const retiredEntriesOk = BUNDLED_MODULES.every((file) =>
    moduleEntriesInBuilder.filter((entry) => entry === file).length === 1,
  );
  const builderWritesOverwrite =
    builder.includes("retired: true") &&
    builder.includes('runtimeMode: "native-ts"') &&
    builder.includes("runtimeAsset: null") &&
    builder.includes("fs.writeFileSync(targetPath, expectedContent") &&
    !/fs\.appendFile(?:Sync)?/.test(builder);
  const verifyChecksRetiredBuilder =
    builder.includes("inspectRetiredModules()") &&
    builder.includes("prunePublicAssets(") &&
    builder.includes("readManifest.retired !== true || readManifest.runtimeAsset !== null");
  const bundleOverwriteOk = retiredEntriesOk && builderWritesOverwrite && verifyChecksRetiredBuilder;

  const nativeRowDecorationsOk =
    /data-pi-native-session-odoo-addons="true"/.test(sidebar) &&
    /className="pi-enh-session-tags-row"/.test(sidebar) &&
    /win\.__PI_ENH_GET_SESSION_TAGS__\s*=\s*getSessionTags;/.test(rtRegistry) &&
    !/function (?:syncSessionTagsRow|removeSessionTagsRowAll|applyInstantVirtualListLayout|syncSessionOdooAddonsRow|syncSessionOdooAddonsLayout|syncSessionOdooAddonsHeight|removeSessionOdooAddonsAll|ensureOdooAddonsLayoutStyle)\(/.test(rtAll + module02) &&
    !/hasSessionTagContentChange|\bsyncSessionTags\s*\(|\bsyncSessionOdooAddons\s*\(/.test(rtComposer + module07) &&
    !/fn:\s*syncSessionTags/.test(rtAll + module06);

  const nativeHistoryLoadOk =
    sessionHook.includes("createSessionLoadDeadline(options?.signal)") &&
    sessionHook.includes("deadline.dispose()") &&
    sessionDeadline.includes("AbortSignal.any([callerSignal, timeout.signal])") &&
    rtSession.includes("wrapSessionHistoryOrderGuard") &&
    !/Anti-Loading-Stuck Watchdog|stuckDetectCount|Detected stale error screen on DOM|Detected session loading stuck/.test(rtAll + module03);

  const nativeTurnNumberOk =
    chatWindow.includes("computeUserTurnNumbers(") && chatWindow.includes("turnNumber={showTurnNumber ?") &&
    messageView.includes('className="pi-enh-turn-number-badge"') && turnNumber.includes("hasEarlierMessages") &&
    rtAll.includes('new Event("pi-native-composer-preferences-change")') &&
    !/syncAllTurnNumberBadges|clearAllTurnNumberBadges|__PI_ENH_(?:SYNC|CLEAR)_TURN_NUMBERS__/.test(rtAll + module02 + module06);

  const safePromptBackupOwner = !/releaseRetainedPromptBackup|handleQueueBackupDelegation|indexedDB\.open\(["']pi-web-prompt-submissions-v1["']/.test(rtAll + module05);

  const nativeSessionModelOk =
    sidebar.includes("<SessionModelLabel sessionId={session.id}") &&
    sessionModelLabel.includes('data-pi-native-session-model="true"') &&
    sessionModelLabel.includes("__PI_ENH_SESSION_MODEL_STORE__") &&
    (rtRegistry.includes("export function createSessionModelStore(") && rtRegistry.includes("const sessionModelStore = createSessionModelStore(")) && rtRegistry.includes("recordSessionModelMetadataFromPayload") &&
    !/syncSessionModelLabels|renderSessionModelLabel|removeSessionModelLabels|querySelector\(["']\.pi-enh-session-model-badge["']\)\?\.remove/.test(rtAll + module02 + module04 + module06 + module07);

  const nativeMarkdownViewerOk =
    fileViewer.includes("displayModes.map(") && fileViewer.includes("updateDisplayMode(") &&
    !fileViewer.includes("copyMarkdownSource") && !fileViewer.includes('title="复制源码全文"') &&
    rtComposer.includes("handleUniversalCrossPlatformFileFetch") &&
    fileViewer.includes("<ExcelSheetPreview") && fileViewer.includes('getFileApiUrl(filePath, "download", sourceSessionId, undefined, executionEngine, connectionId)') &&
    excelPreview.includes("new AbortController()") && excelPreview.includes("requestGenerationRef") &&
    rtAll.includes("pi:excel-sheet-preview-preferences-change") &&
    !/syncExcelViewerMode|renderExcelViewer|loadExcelWorkbook|excelWorkbookCache/.test(rtAll + module06) &&
    !/syncMarkdownViewerMode|decorateMarkdownModeSwitcher|removeMarkdownViewerEnhancements|userExplicitSourcePaths|lastObsidianViewerPath|pi-enh-md-mode-switch/.test(rtAll + module01 + module02 + module06);

  const nativeCollapsedTitleOk =
    statusBar.includes("const showCollapsedTitle = Boolean(") &&
    statusBar.includes('className="pi-enh-collapsed-session-title-badge"') &&
    composerCss.includes(".extension-status-shelf.has-collapsed-title") &&
    composerCss.includes("min-height: 40px") &&
    !/syncCollapsedSessionTitleBadge|removeCollapsedSessionTitleBadge|ensureCollapsedSessionTitleStyles|__PI_ENH_(?:SYNC|REMOVE)_COLLAPSED_SESSION_TITLE__|data-pi-collapsed-title-active/.test(module02 + module05 + module06);

  const nativeSvgCodeOk =
    markdownBody.includes("isCompleteSvgCode(code)") && markdownBody.includes("<SvgCodeBlock") &&
    svgCodeBlock.includes('data-pi-native-svg-code="true"') &&
    svgCodeBlock.includes("URL.revokeObjectURL(") && !/dangerouslySetInnerHTML/.test(svgCodeBlock) &&
    !/function syncSvgCodeBlockPreviews\(|fn:\s*syncSvgCodeBlockPreviews|data-pi-enh-svg-rendered|pi-enh-svg-preview-card/.test(module06);

  const titleModules = [rtAll, module01, module02, module03, module04, module05, module06, module07, module08].join("\n");
  const nativeBrowserTabTitleOk =
    appShell.includes("formatBrowserTabTitle(browserTabAppearance") &&
    appShell.includes("document.title = customBrowserTabTitle") &&
    appShell.includes("document.title = requestedBase") &&
    appShell.includes('window.addEventListener("pi-enh-title-change", syncWindowTitle)') &&
    appShell.includes('window.removeEventListener("pi-enh-title-change", syncWindowTitle)') &&
    !/composeEnhancementWindowTitle|__PI_ENH_COMPOSE_WINDOW_TITLE__/.test(appShell + sidebarBridge + titleModules) &&
    !/document\s*\.\s*title\s*=|document\s*\[\s*["']title["']\s*\]\s*=|Object\.defineProperty\(document,\s*["']title["']|new MutationObserver\(cleanDomTitle\)/.test(titleModules);

  const nativeBrowserTabFaviconOk =
    sources.tabFaviconHook.includes("mountTabFavicon(engine, document, window, logoColor)") &&
    sources.tabFaviconHook.includes("deriveNativeTabStatus(envelope, engine, activeCwd, selectedSessionId)") &&
    sources.tabFaviconHook.includes("icon.dispose()") &&
    sources.tabFavicon.includes("export function buildTabFaviconSvg(") &&
    sources.tabFavicon.includes("export function mountTabFavicon(") &&
    sources.tabFavicon.includes("data-status-ring") &&
    sources.tabFavicon.includes("data-completed-dot") &&
    sources.tabStatus.includes("workspaceKeyOf(") &&
    !/buildStatusSpinnerSvg|syncProjectStatusFavicon|restoreOriginalFavicon|refreshProjectStatusFavicon|restoreStatusIconTimer|projectStatusOriginalIcons|data-pi-enh-status-favicon/.test(titleModules);

  const nativeStatusOwnerOk =
    sidebar.includes('data-pi-native-project-status="true"') &&
    rtRegistry.includes("projectStatusNativeListener") &&
    rtRegistry.includes("pi-web-project-status") &&
    rtRegistry.includes("__PI_ENH_GET_PROJECT_ACTIVITY__: getProjectActivity") &&
    !/decorateProjectStatusRows|syncProjectStatusDots|refreshPendingAskUserSessions|projectStatusNextPoll|pi-web-status-observer-v2/.test(titleModules);

  const checks = [
    createCheck(
      "native-project-status-owner",
      "项目与会话状态由原生快照和原生行持有",
      nativeStatusOwnerOk,
      "增强层仅消费原生按引擎隔离的快照，原生行渲染状态，旧轮询与 DOM 改写已退出。",
      "禁止恢复重复状态轮询、上下文扫表或增强层改写原生会话行。",
      [SOURCE_FILES.sidebar, SOURCE_FILES.module04, SOURCE_FILES.module06],
    ),
    createCheck(
      "native-browser-tab-favicon-owner",
      "浏览器图标由原生状态与渲染器持有",
      nativeBrowserTabFaviconOk,
      "原生消费隔离后的项目状态与原始 SVG，旧增强图标写入和定时器已退出。",
      "禁止恢复增强层图标写入、额外状态定时器或绕过原生状态所有权。",
      [SOURCE_FILES.tabFaviconHook, SOURCE_FILES.tabFavicon, SOURCE_FILES.tabStatus, SOURCE_FILES.module01, SOURCE_FILES.module04, SOURCE_FILES.module07, SOURCE_FILES.module08],
    ),
    createCheck(
      "native-browser-tab-title-owner",
      "浏览器标题由原生 AppShell 持有",
      nativeBrowserTabTitleOk,
      "设置、项目与显式扩展标题由原生统一处理，增强状态不覆写标题。",
      "禁止恢复标签标题 setter、观察器、状态文本拼接或移除原生扩展标题事件。",
      [SOURCE_FILES.appShell, SOURCE_FILES.sidebarBridge, SOURCE_FILES.module01, SOURCE_FILES.module02, SOURCE_FILES.module03, SOURCE_FILES.module04, SOURCE_FILES.module05, SOURCE_FILES.module06, SOURCE_FILES.module07, SOURCE_FILES.module08],
    ),
    createCheck(
      "native-prompt-backup-owner",
      "队列备份仅由原生会话身份管理",
      safePromptBackupOwner,
      "旧文档级盲删、盲重发及独立 IndexedDB 写入口已退出。",
      "禁止恢复按 requestId 跨会话盲删或绕过原生消息投递。",
      [SOURCE_FILES.module05],
    ),
    createCheck(
      "native-turn-number-owner",
      "对话轮号由原生消息状态持有",
      nativeTurnNumberOk,
      "原生消息计算历史轮号并响应偏好变更，旧轮号 DOM 插删和重扫退出。",
      "禁止恢复轮号 DOM 补插、删除或绕过历史顺序判断。",
      [SOURCE_FILES.chatWindow, SOURCE_FILES.messageView, SOURCE_FILES.turnNumber, SOURCE_FILES.module02, SOURCE_FILES.module06],
    ),
    createCheck(
      "native-session-model-owner",
      "会话模型标签由原生会话行渲染",
      nativeSessionModelOk,
      "React 行负责标签节点；元数据仍由单一增强缓存及队列提供，旧 DOM 增删和专用重扫退出。",
      "禁止重新向 React 行插入或删除模型标签，必须保留元数据缓存服务。",
      [SOURCE_FILES.sidebar, SOURCE_FILES.sessionModelLabel, SOURCE_FILES.module02, SOURCE_FILES.module04, SOURCE_FILES.module06, SOURCE_FILES.module07],
    ),
    createCheck(
      "native-markdown-viewer-owner",
      "Markdown 预览模式与复制由原生文件抽屉持有",
      nativeMarkdownViewerOk,
      "原生文件抽屉持有模式、复制及来源绑定的表格预览；旧重复控件退出。",
      "禁止恢复 Markdown 双控件或移除独立文件/表格能力。",
      [SOURCE_FILES.fileViewer, SOURCE_FILES.excelPreview, SOURCE_FILES.module01, SOURCE_FILES.module02, SOURCE_FILES.module06],
    ),
    createCheck(
      "native-collapsed-title-owner",
      "折叠标题由原生状态栏持有",
      nativeCollapsedTitleOk,
      "React 决定显示与交互，静态 CSS 保留已验几何，旧扫描和 DOM 改写路径已退出。",
      "禁止恢复折叠标题后置样式、状态或 DOM 覆盖。",
      [SOURCE_FILES.statusBar, SOURCE_FILES.composerCss, SOURCE_FILES.module02, SOURCE_FILES.module05, SOURCE_FILES.module06],
    ),
    createCheck(
      "native-svg-code-owner",
      "SVG 代码预览由原生代码块持有",
      nativeSvgCodeOk,
      "React 代码块持有预览、源码及资源释放；旧 SVG pre 后置替换与调度已退出。",
      "禁止恢复 SVG pre DOM 替换或丢失原生预览/对象 URL 清理。",
      [SOURCE_FILES.markdownBody, SOURCE_FILES.svgCodeBlock, SOURCE_FILES.module06],
    ),
    createCheck(
      "native-history-load-owner",
      "会话加载及错误恢复由原生请求所有者管理",
      nativeHistoryLoadOk,
      "原生读取组合超时与调用方取消；旧加载/错误 DOM 看门狗退出，历史顺序保护仍保留。",
      "禁止重新引入 DOM 文案/颜色看门狗或移除原生读取期限、调用方取消和历史顺序保护。",
      [SOURCE_FILES.sessionHook, SOURCE_FILES.sessionDeadline, SOURCE_FILES.module03],
    ),
    createCheck(
      "native-row-decorations",
      "会话标签与更新胶囊仅由原生行渲染",
      nativeRowDecorationsOk,
      "模块02保留数据与纯几何，React独占标签节点及虚拟坐标；旧渲染和观察器修补路径已退出。",
      "禁止重新引入标签/更新胶囊DOM渲染、手工height/top补偿或标签观察器自愈。",
      [SOURCE_FILES.sidebar, SOURCE_FILES.module02, SOURCE_FILES.module06, SOURCE_FILES.module07],
    ),
    createCheck(
      "composer-native-single",
      "输入框由单一原生 textarea 所有",
      nativeComposerOk,
      "ChatInput 保留唯一受控原生 textarea；两独立native文件入口。",
      "ChatInput 必须只有一个带 chat-input-textarea 标识的受控 textarea、两独立native文件入口和原生布局所有权标记，且不能添加 contentEditable 或 textbox。",
      [SOURCE_FILES.chatInput],
    ),
    createCheck(
      "composer-legacy-adapter",
      "输入增强适配原生输入框",
      composerAdapterOk,
      "module05 优先绑定 React textarea，现有附件、快捷操作等增强可继续保留。",
      "module05 必须先查找 textarea.chat-input-textarea，且不能创建第二个 textarea、contentEditable 编辑器或 textbox。",
      [SOURCE_FILES.module05],
    ),
    createCheck(
      "composer-native-submission-owner",
      "原生输入框统一拥有发送状态和提交入口",
      nativeSubmissionOwnerOk,
      "增强仅准备 payload 和通知状态；ChatInput 执行普通、引导与后续提交。",
      "禁止恢复旧捕获提交、React 私有属性调用或增强直接修改原生发送按钮 disabled；使用原生提交与状态桥。",
      [SOURCE_FILES.chatInput, SOURCE_FILES.module04, SOURCE_FILES.module05],
    ),
    createCheck(
      "settings-single-navigation",
      "设置由单一原生导航承载",
      settingsNavOk,
      "原生设置区与启用的 legacy 扩展共用一个对话框导航。",
      "SettingsPanel 必须保留含 notifications/tags/help/execution-engine/collaboration 在内的全部原生区，禁止 module08 再次接管 maintenance/notifications/tags，将启用的 legacy 扩展显式追加到同一导航，并只声明一个对话框根节点。",
      [SOURCE_FILES.settingsPanel],
    ),
    createCheck(
      "minimap-native-owner-loading",
      "Minimap 在加载期声明原生所有权",
      minimapLoadingOwnerOk,
      "隐藏占位与可见轨道都声明 data-minimap-native-owner，module06 可在加载阶段识别 native rail。",
      "ChatMinimap 的 hidden 占位和可见轨道都必须带 native owner 标记，module06 必须以该标记识别 native minimap。",
      [SOURCE_FILES.chatMinimap, SOURCE_FILES.module06],
    ),
    createCheck(
      "minimap-legacy-yield",
      "Minimap 仅保留原生适配",
      minimapLegacyYieldOk,
      "module06 仅转发偏好和原生导航接口，没有第二套 Minimap。",
      "module06 必须保留原生接口与偏好事件，禁止恢复已退役的渲染、样式和交互实现。",
      [SOURCE_FILES.module06],
    ),
    createCheck(
      "composer-scheduler-scope",
      "输入区调度保留交互控件",
      schedulerScopeOk,
      "module07 以原生 textarea 限定编辑器变更，并保留菜单与对话框同步路径。",
      "module07 的编辑区变更过滤必须识别原生 textarea、排除菜单/对话框，并由 DOM 同步循环实际调用。",
      [SOURCE_FILES.module07],
    ),
    createCheck(
      "brand-inline-vector",
      "品牌标识保留原生矢量字标",
      inlineBrandOk,
      "PiWebBrand 保留 Agent Web Plus inline SVG 字标，不引入图片叠层。",
      "PiWebBrand 必须保留 inline SVG 字标 Agent Web Plus 和 wordmark 锚点，不能改为 img/image 叠层。",
      [SOURCE_FILES.brand],
    ),
    createCheck(
      "bundle-deterministic-overwrite",
      "增强 bundle 按模块确定性覆盖",
      bundleOverwriteOk,
      "指定模块顺序进入 bundle，主文件与 public 镜像均覆盖写入；验证器检查字节一致和核心 bundle 唯一。",
      "builder 必须按确定模块顺序合并并覆盖 primary/mirror 输出，且保留字节一致与 public 核心 bundle 唯一性验证；不能改为追加写入。",
      [SOURCE_FILES.builder],
    ),
    createCheck(
      "no-legacy-code-scan-observer",
      "06 退役 codeBlockScanObserver（由 NativeCodeScanPre 原生持有）",
      !(rtComposer + module06).includes("codeBlockScanObserver"),
      "06 已彻底移除 codeBlockScanObserver，代码块防翻译/拼写保护由 React 原生持有。",
      "06 不得重新引入 codeBlockScanObserver MutationObserver。",
      [SOURCE_FILES.module06],
    ),
    createCheck(
      "no-idle-800ms-interval",
      "06 退役 800ms 空闲轮询定时器 mainSyncIntervalId",
      !/mainSyncIntervalId\s*=\s*addManagedInterval/.test(rtComposer + module06),
      "06 已将 mainSyncIntervalId 替换为纯事件驱动监听，无空闲周期唤醒。",
      "06 不得重新引入 mainSyncIntervalId = addManagedInterval(...) 周期轮询。",
      [SOURCE_FILES.module06],
    ),
    createCheck(
      "no-chat-text-sync-steps",
      "06 ALL_SYNC_STEPS 无 chat-text 遗留 DOM 全树扫描",
      !/scope:\s*["']chat-text["']/.test(
        (() => {
          const sIdx = rtComposer.indexOf("const ALL_SYNC_STEPS");
          if (sIdx < 0) return "";
          const eIdx = rtComposer.indexOf("];", sIdx);
          return eIdx >= 0 ? rtComposer.slice(sIdx, eIdx + 2) : "";
        })()
      ),
      "06 ALL_SYNC_STEPS 中 scope: \"chat-text\" 步骤已清空，流式输出期间零 DOM 扫描。",
      "06 ALL_SYNC_STEPS 不得恢复任何 scope: \"chat-text\" 遗留 DOM 扫描步骤。",
      [SOURCE_FILES.module06],
    ),
    createCheck(
      "no-static-react-markdown-in-message-view",
      "MessageView 移除静态 react-markdown 首屏依赖",
      !/import\s+ReactMarkdown\s+from\s+["']react-markdown["']/.test(messageView),
      "MessageView 已移除静态 react-markdown 导入，首屏 JS chunk 不再静态打入 react-markdown。",
      "MessageView 不得重新引入静态 import ReactMarkdown from \"react-markdown\"。",
      [SOURCE_FILES.messageView, SOURCE_FILES.userMessageView, SOURCE_FILES.messageDiffRenderers, SOURCE_FILES.messageToolBlocks, SOURCE_FILES.messageHelpers],
    ),
    createCheck(
      "legacy-modules-retired",
      "legacy enhancements/modules/01..08 已彻底退役为空注释",
      [module01, module02, module03, module04, module05, module06, module07, module08].every(
        (m) => m.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "").trim() === "",
      ),
      "enhancements/modules/01..08 均不包含任何可执行语句，运行时完全由 lib/enhancements-runtime/ 承载。",
      "禁止向已退役的 enhancements/modules/01..08 重新写入可执行 JS 代码。",
      [SOURCE_FILES.module01, SOURCE_FILES.module08],
    ),
    createCheck(
      "no-swarm-panel-state-in-chat-window",
      "ChatWindow 使用 swarm-list-lite 替代 swarm-panel-state",
      !chatWindow.includes("./swarm-panel-state"),
      "ChatWindow 已切换为轻量 swarm-list-lite，swarm-panel-state 不再进入首屏 chunk。",
      "ChatWindow 不得从 ./swarm-panel-state 导入，应保持使用 @/lib/swarm-list-lite。",
      [SOURCE_FILES.chatWindow],
    ),
  ];

  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

function readSourceSnapshot(sourceDir) {
  const snapshot = {};
  for (const [key, relativePath] of Object.entries(SOURCE_FILES)) {
    const fullPath = path.join(sourceDir, relativePath);
    try {
      snapshot[key] = fs.readFileSync(fullPath, "utf8");
    } catch (error) {
      throw new Error(`无法读取 ${relativePath}：${error.message}`);
    }
  }
  return snapshot;
}

function parseArgs(argv) {
  let sourceDir = null;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      continue;
    }
    if (arg === "--source-dir") {
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) {
        throw new Error("--source-dir 后必须提供候选源码目录。");
      }
      sourceDir = argv[i + 1];
      i += 1;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }

  if (!showHelp && !sourceDir) {
    throw new Error("必须通过 --source-dir 指定要检查的 Pi Web 候选目录。");
  }
  return { sourceDir, showHelp };
}

function main(argv = process.argv.slice(2)) {
  try {
    const args = parseArgs(argv);
    if (args.showHelp) {
      console.log("用法：node enhancements/check-release-ownership.cjs --source-dir <Pi-Web-源码目录>");
      return 0;
    }

    const sourceDir = path.resolve(args.sourceDir);
    const report = checkReleaseOwnership(readSourceSnapshot(sourceDir));
    for (const check of report.checks) {
      const icon = check.ok ? "通过" : "失败";
      const files = check.files.length > 0 ? `（${check.files.join("、")}）` : "";
      console.log(`${check.ok ? "✓" : "✗"} ${icon}：${check.name}。${check.message}${files}`);
    }
    if (!report.ok) {
      console.error(`Pi Web 发布防叠层检查失败：${report.checks.filter((check) => !check.ok).length} 项未通过。`);
      return 1;
    }
    console.log(`Pi Web 发布防叠层检查通过：${report.checks.length} 项源码所有权契约成立。`);
    return 0;
  } catch (error) {
    console.error(`Pi Web 发布防叠层检查无法执行：${error.message}`);
    return 2;
  }
}

module.exports = {
  SOURCE_FILES,
  checkReleaseOwnership,
};

if (require.main === module) {
  process.exitCode = main();
}

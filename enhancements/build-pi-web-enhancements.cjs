#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const vm = require("node:vm");

const PRIMARY_BUNDLE_PATH = path.join(__dirname, "pi-web-enhancements.js");
const MIRROR_BUNDLE_PATH = path.join(__dirname, "..", "public", "pi-web-enhancements.js");
const MODULES_DIR = path.join(__dirname, "modules");
const MANIFEST_PATH = path.join(MODULES_DIR, "manifest.json");
const PACKAGE_VERSION = require(path.join(__dirname, "..", "package.json")).version;

const MODULE_SPECS = [
  {
    index: 1,
    id: "01-bootstrap-and-core-state",
    name: "01-bootstrap-and-core-state.js",
    file: "01-bootstrap-and-core-state.js",
    startAnchor: null,
    responsibility:
      "IIFE 启动引导、路由自愈保护、页面标题脱敏防抖、顶层 TDZ 声明提升、Managed Lifecycle 零泄漏注册表、原生样式生命周期契约、通知偏好与历史、Toast 与剪贴板工具。",
  },
  {
    index: 2,
    id: "02-plugin-registry-and-settings-schema",
    name: "02-plugin-registry-and-settings-schema.js",
    file: "02-plugin-registry-and-settings-schema.js",
    startAnchor: "// 0. Enhancement Plugins Registry (网页插件注册与管理)",
    includePrecedingBanner: true,
    responsibility:
      "ENHANCEMENT_PLUGINS (76 个插件) 注册表与默认配置 Schema、模块与插件启闭持久化、用户消息状态对齐与大图去重、会话置顶/归档/背景色/多维彩色标签/Odoo 插件更新状态胶囊与分组保留策略。",
  },
  {
    index: 3,
    id: "03-session-cache-and-sync-engine",
    name: "03-session-cache-and-sync-engine.js",
    file: "03-session-cache-and-sync-engine.js",
    startAnchor: "// 0.2 Session Memory Cache (会话内存秒开与长会话优化)",
    includePrecedingBanner: true,
    responsibility:
      "会话内存秒开缓存 (Session Memory Cache)、CacheStorage/IndexedDB 统一持久化存储抽象、会话历史顺序防回退守卫 (session-history-order-guard)、高性能会话搜索 LRU 缓存与归档折叠管理、权威终态核验引擎 (Terminal Reconcile Engine)、原生缓存预加载与跨端多标签页同步。",
  },
  {
    index: 4,
    id: "04-sidebar-and-session-management",
    name: "04-sidebar-and-session-management.js",
    file: "04-sidebar-and-session-management.js",
    startAnchor: "// 1. Session Row Context Menu (右键会话菜单)",
    includePrecedingBanner: true,
    responsibility:
      "侧边栏会话行右键上下文菜单、未读水位线管理、会话行内重命名与双击重命名、快捷引用工具条与文本批注 (Quote Toolbar & Annotations)、ask_user 网页原生选择器与四题交互原型、跨项目会话状态提示 (Cross-project Session Status Indicator)。",
  },
  {
    index: 5,
    id: "05-composer-and-input-workflow",
    name: "05-composer-and-input-workflow.js",
    file: "05-composer-and-input-workflow.js",
    startAnchor: "// 2.6 AI Quick Actions (同轮 AI 结构化选择 + 安全兜底)",
    includePrecedingBanner: true,
    responsibility:
      "AI 快捷操作建议、空输入发送继续、输入框草稿与图片本地记忆、文件直接粘贴与拖放胶囊卡片、输入框图片点击放大、流式思考聚合守卫、运行中切换后续模型、Cursor/Codex 风格统一输入框与模型思考胶囊、Markdown 格式化粘贴、Goal/Plan 模式、@ 提及聚焦插件、全站图片双击预览、右侧面板会话绑定、移动端软键盘与手势守护、会话批量管理与删除。",
  },
  {
    index: 6,
    id: "06-chat-view-and-tool-cards",
    name: "06-chat-view-and-tool-cards.js",
    file: "06-chat-view-and-tool-cards.js",
    startAnchor: "// 3. Task Total Duration & Turn Usage Tooltips (点击展开耗时拆解与消耗明细气泡)",
    includePrecedingBanner: true,
    responsibility:
      "回合耗时拆解与消耗明细气泡、工具调用自动折叠与子代理派发卡片增强、孤立过程消息吸附聚合器、会话压缩摘要自动折叠、runAllSyncOperations 全量同步步骤编排、原生消息字体与滚动条增强、目录选择器悬停与新建文件夹、Minimap 全导航、回到底部按钮、会话阅读位置记忆与恢复、代码块免扫描保护、本地路径快捷唤起与 Obsidian/Markdown 预览增强。",
  },
  {
    index: 7,
    id: "07-kernel-scheduler-and-observers",
    name: "07-kernel-scheduler-and-observers.js",
    file: "07-kernel-scheduler-and-observers.js",
    startAnchor: "// Debounced DOM Synchronization and Mutex Guard",
    includePrecedingBanner: false,
    responsibility:
      "防抖 DOM 同步调度器 (scheduleDomSync)、聊天区/弹窗/侧边栏 MutationObserver 观察器、耗时与用量明细浮层渲染 (showDurationTooltip / showUsageTooltip)、实时运行秒表与浏览器标签页计时器 (Live Running Stopwatch)、思考深度持久化与自动恢复。",
  },
  {
    index: 8,
    id: "08-settings-panels-and-lifecycle",
    name: "08-settings-panels-and-lifecycle.js",
    file: "08-settings-panels-and-lifecycle.js",
    startAnchor: "// 设置对话框可调节尺寸与侧边栏可调节宽度 (Settings Dialog & Sidebar Resizable)",
    includePrecedingBanner: true,
    responsibility:
      "设置对话框尺寸与侧边栏宽度拖拽调节、设置侧边栏折叠控制器、设置弹窗增强插件面板与归档管理标签页、设置项双击快捷入口与底部快捷栏、全局用量与成本大盘 (Usage & Cost Dashboard)、静默热载探针、零泄漏清理钩子 (__PI_WEB_ENHANCEMENTS_CLEANUP__)、Plugin Micro-Kernel 异常隔离沙箱与首屏 0ms 同步立即执行挂载。",
  },
];

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function splitIntoLineChunks(rawText) {
  return rawText.match(/[^\n]*\n|[^\n]+/g) || [];
}

function validateSyntaxGate(code, filename = "pi-web-enhancements.js") {
  // Strictly compile-only syntax gate via vm.Script (never execute/eval in Node to avoid libuv handle leaks)
  new vm.Script(code, { filename });
  const requiredTokens = [
    "__PI_ENH_KERNEL_HEALTH__",
    "runIsolatedKernelStep",
    "initialDomSyncImmediate",
    "__PI_ENH_IS_PLUGIN_ENABLED__",
    "__PI_WEB_ENHANCEMENTS_LOADED__",
  ];
  for (const token of requiredTokens) {
    if (!code.includes(token)) {
      throw new Error(`Missing required kernel token in bundle: ${token}`);
    }
  }
}

function validateOwnershipGate() {
  const { SOURCE_FILES, checkReleaseOwnership } = require("./check-release-ownership.cjs");
  const sources = Object.fromEntries(Object.entries(SOURCE_FILES).map(([key, file]) =>
    [key, fs.readFileSync(path.join(__dirname, "..", file), "utf8")]));
  for (const file of ["components/FileViewer.tsx", "components/MermaidBlock.tsx"]) {
    const code = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    if (code.includes("Prism as SyntaxHighlighter") || code.includes("dist/cjs/styles/prism")) {
      throw new Error("不可重新同步引入完整高亮/主题：" + file);
    }
  }
  const report = checkReleaseOwnership(sources);
  if (!report.ok) throw new Error("发布所有权门禁失败：" + report.checks.filter(c => !c.ok).map(c => c.name).join("、"));
  const module03 = fs.readFileSync(path.join(MODULES_DIR, "03-session-cache-and-sync-engine.js"), "utf8");
  for (const token of ["captureDomSessionSnapshot(", "showSessionDomSnapshotOverlay(", "showSessionStaticLoadingPlaceholder("]) {
    if (module03.includes(token)) throw new Error("会话显示必须由原生缓存拥有：" + token);
  }
  const module08 = fs.readFileSync(path.join(MODULES_DIR, "08-settings-panels-and-lifecycle.js"), "utf8");
  const maintenanceNative = fs.readFileSync(path.join(__dirname, "..", "components/settings/GeneralMaintenanceSection.tsx"), "utf8");
  if (!maintenanceNative.includes("__PI_AGENT_UPDATE_STATE__") || maintenanceNative.includes("\"0.99.1\"")) {
    throw new Error("原生设置版本卡片必须读取现有版本状态，不能使用独立的旧版默认值");
  }
  const chatWindowSrc = fs.readFileSync(path.join(__dirname, "..", "components/ChatWindow.tsx"), "utf8");
  if (!chatWindowSrc.includes("@/lib/swarm-list-lite") || !chatWindowSrc.includes("useChatViewEnhancements") || !chatWindowSrc.includes("NativeQuoteAnnotations")) {
    throw new Error("ChatWindow 必须接入 swarm-list-lite、useChatViewEnhancements 与懒挂载 NativeQuoteAnnotations");
  }
  const module01 = fs.readFileSync(path.join(MODULES_DIR, "01-bootstrap-and-core-state.js"), "utf8");
  const layout = fs.readFileSync(path.join(__dirname, "..", "app/layout.tsx"), "utf8");
  const nativeStyles = fs.readFileSync(path.join(__dirname, "..", "app/enhancements.css"), "utf8");
  if (!layout.includes('import "./enhancements.css";') || !nativeStyles.includes(".pi-enh-quote-bar")) {
    throw new Error("共享增强样式必须由原生首帧样式流水线拥有");
  }
  const shell = fs.readFileSync(path.join(__dirname, "..", "components/AppShell.tsx"), "utf8");
  const shortcuts = fs.readFileSync(path.join(__dirname, "..", "components/SettingsShortcuts.tsx"), "utf8");
  if (!shell.includes("<SettingsShortcuts") || !shortcuts.includes("useSyncExternalStore(") || !shortcuts.includes("key={id}") ||
      !module08.includes("abi.setSidebarShortcuts(getStoredQuickShortcuts())") ||
      module08.includes("function locateShortcutsContainer(") || module08.includes("function bindShortcutButtonsEvents(") ||
      nativeStyles.includes(".pi-enh-shortcuts-bar") || nativeStyles.includes('.sidebar-container > div:last-child:not([data-pi-enh-shortcuts-disabled="true"])')) {
    throw new Error("快捷入口必须由原生组件渲染：增强层只能同步偏好，不可隐藏、替换或清除原生按钮焦点");
  }
  if (module01.includes("styleEl.textContent") || module01.includes("initLogoInstantCache") || /Node\.prototype\.insertBefore\s*=/.test(module01)) {
    throw new Error("已迁移的共享样式/Logo/DOM所有权不能再次通过运行时覆盖");
  }
  if (module01.includes("contain-intrinsic-size: auto 130px")) throw new Error("原生会话不能使用增强层估算消息高度");
  for (const token of ["triggerSessionScrollRestore(", "hookScrollContainerScrollTo(", "sessionScrollMemory = new Map"]) {
    if (sources.module06.includes(token)) throw new Error("阅读位置必须由原生组件拥有：" + token);
  }
  if (sources.module06.includes("make_xlsx_lib") || sources.module06.includes("/*! xlsx.js")) {
    throw new Error("Excel 引擎不可重新内联进增强主包");
  }
}

function validateOptionalLoaderOwnership(code) {
  if (/\b__PI_ENH_LOAD_OPTIONAL__\s*=(?!=)/.test(code)) {
    throw new Error("可选组件加载器只能由构建生成，原始模块不可重复定义");
  }
}

function getSharedPrefixParts(writeAssets = false) {
  // One geometry source for React chips, menu icons, and the legacy SVG asset.
  const modeIcons = require("../lib/composer-mode-icons.json");
  const iconPaths = (mode) => modeIcons[mode].map(d => `<path d="${d}" />`).join("");
  const iconGroup = (mode) => `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${iconPaths(mode)}</g>`;
  const modeIconCode = `var COMPOSER_MODE_ICON_MARKUP = ${JSON.stringify(Object.fromEntries(Object.keys(modeIcons).map(mode => [mode, iconGroup(mode)])))};`;
  const sprite = '<svg xmlns="http://www.w3.org/2000/svg">\n' + Object.keys(modeIcons).map(mode =>
    `  <symbol id="${mode}" viewBox="0 0 24 24">${iconGroup(mode)}</symbol>`).join('\n') + '\n</svg>\n';
  const spritePath = path.join(__dirname, "..", "public/icons/composer-mode-icons.svg");
  if (writeAssets) fs.writeFileSync(spritePath, sprite);
  else if (fs.readFileSync(spritePath, "utf8") !== sprite) throw new Error("模式图标资源漂移，请正常构建");
  const usageLedger = fs.readFileSync(path.join(__dirname, "usage-ledger-core.js"), "utf8");
  const serverUsageCore = path.join(__dirname, "..", "bin", "usage-guard", "usage-ledger-core.js");
  if (writeAssets) fs.writeFileSync(serverUsageCore, usageLedger);
  else if (fs.readFileSync(serverUsageCore, "utf8") !== usageLedger) {
    throw new Error("服务端与网页用量聚合代码不同步，请正常构建");
  }
  const { script: optionalLoader } = require("./build-optional-assets.cjs").buildOptionalAssets(__dirname, { write: writeAssets });
  const { extractEnhancementMetadata, buildFastPluginReaderSnippet, buildNativePluginSettingsModuleCode } = require("./pi-web-settings-prepaint.cjs");
  const metadata = extractEnhancementMetadata(path.join(MODULES_DIR, "02-plugin-registry-and-settings-schema.js"));
  const nativePath = path.join(__dirname, "..", "lib", "enhancement-settings.generated.ts");
  const nativeCode = buildNativePluginSettingsModuleCode(metadata);
  if (writeAssets) fs.writeFileSync(nativePath, nativeCode);
  else if (!fs.existsSync(nativePath) || fs.readFileSync(nativePath, "utf8") !== nativeCode) {
    throw new Error("原生设置元数据漂移，请运行增强构建同步 canonical schema");
  }
  const reader = buildFastPluginReaderSnippet(metadata);
  return { modeIconCode, usageLedger, optionalLoader, reader };
}

function buildPublicBundle(bundleBuffer, writeAssets = false) {
  validateOptionalLoaderOwnership(bundleBuffer.toString("utf8"));
  const { modeIconCode, usageLedger, optionalLoader, reader } = getSharedPrefixParts(writeAssets);
  if (bundleBuffer.includes(Buffer.from("PiUsagePanel =")) || bundleBuffer.includes(Buffer.from("make_xlsx_lib"))) throw new Error("低频组件重复内联，已阻止发布");
  const prefix = Buffer.from(`${modeIconCode}\n;\n${usageLedger}\n;\n${optionalLoader}\n;\n${reader}\n;\n`, "utf8");
  return Buffer.concat([prefix, bundleBuffer]);
}

function extractConstArrayLiteral(source, varName) {
  const marker = `  const ${varName} = [`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing ${varName} declaration in bundle`);
  const arrStart = source.indexOf("[", start);
  let depth = 0;
  let inStr = null;
  let end = -1;
  for (let i = arrStart; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (ch === "\\") { i++; continue; }
      if (ch === "`" && inStr === "`") { inStr = null; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue; }
    if (ch === "/" && source[i + 1] === "/") { while (i < source.length && source[i] !== "\n") i++; continue; }
    if (ch === "/" && source[i + 1] === "*") { while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++; i++; continue; }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) throw new Error(`Unterminated array literal: ${varName}`);
  let stmtEnd = end;
  while (stmtEnd < source.length && source[stmtEnd] !== ";") stmtEnd++;
  if (source[stmtEnd] === ";") stmtEnd++;
  const literal = source.slice(arrStart, end);
  const value = vm.runInNewContext(`(${literal})`);
  return { start, end: stmtEnd, value };
}

function compactModuleDef(mod) {
  const out = { id: mod.id, features: Array.isArray(mod.features) ? mod.features : [] };
  if (mod.defaultEnabled !== undefined) out.defaultEnabled = mod.defaultEnabled;
  if (mod.alwaysOn) out.alwaysOn = true;
  if (mod.alwaysOff) out.alwaysOff = true;
  return out;
}

function compactPluginDef(plugin) {
  const out = { id: plugin.id };
  if (plugin.moduleId !== undefined) out.moduleId = plugin.moduleId;
  if (plugin.defaultEnabled !== undefined) out.defaultEnabled = plugin.defaultEnabled;
  if (plugin.alwaysOn) out.alwaysOn = true;
  if (plugin.alwaysOff) out.alwaysOff = true;
  if (Array.isArray(plugin.settings) && plugin.settings.length > 0) {
    out.settings = plugin.settings.map((s) => {
      const compact = { key: s.key, type: s.type, default: s.default };
      if (s.min !== undefined) compact.min = s.min;
      if (s.max !== undefined) compact.max = s.max;
      if (s.step !== undefined) compact.step = s.step;
      if (Array.isArray(s.options)) {
        compact.options = s.options.map((opt) => (typeof opt === "object" && opt !== null ? { value: opt.value } : opt));
      }
      return compact;
    });
  }
  return out;
}

function stripPluginUiStringsForCore(coreCode) {
  const modulesLit = extractConstArrayLiteral(coreCode, "ENHANCEMENT_MODULES");
  const fullModules = modulesLit.value;
  const compactModulesCode = `  const ENHANCEMENT_MODULES = ${JSON.stringify(fullModules.map(compactModuleDef))};`;
  let updated = coreCode.slice(0, modulesLit.start) + compactModulesCode + coreCode.slice(modulesLit.end);

  const pluginsLit = extractConstArrayLiteral(updated, "ENHANCEMENT_PLUGINS");
  const fullPlugins = pluginsLit.value;
  const compactPluginsCode = `  const ENHANCEMENT_PLUGINS = ${JSON.stringify(fullPlugins.map(compactPluginDef))};`;
  updated = updated.slice(0, pluginsLit.start) + compactPluginsCode + updated.slice(pluginsLit.end);

  return { coreCode: updated, fullModules, fullPlugins };
}

// Core bridge & lazy proxies with AST-verified zero-leak scope binding
const MUTABLE_SHARED_CORE_BINDINGS = new Set([
  "isDisposed",
  "isMutatingInternally",
  "bridgeBaseSyncUrl",
  "quickActionsDraftConfig",
  "quickActionsDraftGeneration",
  "quickActionsSyncStatus",
  "latestKnownSessionGroups",
  "annotationRail",
  "annotationBadge",
  "annotationDraftMarker",
  "annotationItems",
  "activeZoomDialog",
  "composerQueuePanel",
]);

function collectTopLevelDecls(code) {
  const ts = require("typescript");
  const sf = ts.createSourceFile("scope.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const decls = new Set();
  function walkStmts(stmts) {
    for (const s of stmts) {
      if (ts.isFunctionDeclaration(s) && s.name) decls.add(s.name.text);
      if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) decls.add(d.name.text);
        }
      }
    }
  }
  if (sf.statements.length === 1 && ts.isExpressionStatement(sf.statements[0])) {
    let expr = sf.statements[0].expression;
    if (ts.isCallExpression(expr) && ts.isParenthesizedExpression(expr.expression)) expr = expr.expression.expression;
    if ((ts.isFunctionExpression(expr) || ts.isArrowFunction(expr)) && expr.body && ts.isBlock(expr.body)) {
      walkStmts(expr.body.statements);
      return decls;
    }
  }
  walkStmts(sf.statements);
  return decls;
}

const KNOWN_BROWSER_GLOBALS = new Set([
  "window","document","globalThis","self","console","Math","Date","JSON","Map","Set","WeakMap","WeakSet",
  "Promise","Error","TypeError","RangeError","SyntaxError","DOMException","RegExp","URL","URLSearchParams","CustomEvent","Event",
  "AbortController","AbortSignal","Intl","Number","String","Boolean","Array","ArrayBuffer","Uint8Array","Object","Function","Symbol","BigInt",
  "localStorage","sessionStorage","navigator","location","history","performance","requestAnimationFrame","cancelAnimationFrame",
  "requestIdleCallback","cancelIdleCallback","setTimeout","clearTimeout","setInterval","clearInterval","queueMicrotask",
  "MutationObserver","ResizeObserver","IntersectionObserver","Node","Element","HTMLElement","HTMLInputElement","HTMLTextAreaElement",
  "HTMLButtonElement","HTMLImageElement","HTMLAnchorElement","HTMLSelectElement","FormData","File","Blob","FileReader","FileList",
  "ClipboardEvent","KeyboardEvent","MouseEvent","PointerEvent","Range","Selection","NodeFilter","getComputedStyle","CSS",
  "indexedDB","BroadcastChannel","Audio","AudioContext","webkitAudioContext","Notification","crypto","fetch","Headers","Request","Response",
  "encodeURIComponent","decodeURIComponent","encodeURI","decodeURI","parseInt","parseFloat","isNaN","isFinite","undefined","NaN","Infinity",
  "structuredClone","atob","btoa","alert","confirm","prompt","Image","TextEncoder","TextDecoder","DOMParser","XMLSerializer",
  "matchMedia","innerWidth","innerHeight","visualViewport","devicePixelRatio","scrollTo","getSelection","arguments",
  "COMPOSER_MODE_ICON_MARKUP","PiUsageLedger","__PI_ENH_CHUNK_MANIFEST__"
]);

function analyzeFreeIdentifiers(code) {
  const ts = require("typescript");
  const sf = ts.createSourceFile("chunk.js", code, ts.ScriptTarget.Latest, true);
  const free = new Set();
  const assignedFree = new Set();
  const scopeStack = [];
  function addPat(pat, set) {
    if (!pat) return;
    if (ts.isIdentifier(pat)) set.add(pat.text);
    else if (ts.isObjectBindingPattern(pat) || ts.isArrayBindingPattern(pat)) {
      for (const el of pat.elements) addPat(el.name || el, set);
    } else if (ts.isBindingElement(pat)) addPat(pat.name, set);
  }
  function collectBodyDecls(nodes, set) {
    function walk(n) {
      if (ts.isFunctionDeclaration(n) && n.name) { set.add(n.name.text); return; }
      if (ts.isClassDeclaration(n) && n.name) { set.add(n.name.text); return; }
      if (ts.isVariableDeclaration(n)) addPat(n.name, set);
      if (ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isFunctionDeclaration(n)) return;
      ts.forEachChild(n, walk);
    }
    if (Array.isArray(nodes)) nodes.forEach(walk);
    else walk(nodes);
  }
  function isDeclared(name) {
    for (let i = scopeStack.length - 1; i >= 0; i--) if (scopeStack[i].has(name)) return true;
    return false;
  }
  function markTargetAssigned(target) {
    if (!target) return;
    if (ts.isIdentifier(target) && !isDeclared(target.text) && !KNOWN_BROWSER_GLOBALS.has(target.text)) {
      assignedFree.add(target.text);
    } else if (ts.isParenthesizedExpression(target)) {
      markTargetAssigned(target.expression);
    }
  }
  function visit(n) {
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      const s = new Set();
      if (n.name && ts.isIdentifier(n.name) && ts.isFunctionExpression(n)) s.add(n.name.text);
      for (const p of n.parameters) addPat(p.name, s);
      if (n.body && ts.isBlock(n.body)) collectBodyDecls(n.body.statements, s);
      scopeStack.push(s);
      if (n.body) visit(n.body);
      scopeStack.pop();
      return;
    }
    if (ts.isBlock(n)) {
      const s = new Set();
      for (const st of n.statements) {
        if (ts.isVariableStatement(st) && (st.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) {
          for (const d of st.declarationList.declarations) addPat(d.name, s);
        }
      }
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) {
      const s = new Set();
      if (n.initializer && ts.isVariableDeclarationList(n.initializer)) {
        for (const d of n.initializer.declarations) addPat(d.name, s);
      }
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isCatchClause(n)) {
      const s = new Set();
      if (n.variableDeclaration) addPat(n.variableDeclaration.name, s);
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      markTargetAssigned(n.left);
    } else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
      markTargetAssigned(n.operand);
    }
    if (ts.isPropertyAccessExpression(n)) { visit(n.expression); return; }
    if (ts.isPropertyAssignment(n)) {
      if (ts.isComputedPropertyName(n.name)) visit(n.name.expression);
      visit(n.initializer);
      return;
    }
    if (ts.isShorthandPropertyAssignment(n)) {
      if (!isDeclared(n.name.text) && !KNOWN_BROWSER_GLOBALS.has(n.name.text)) free.add(n.name.text);
      return;
    }
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n) || ts.isLabeledStatement(n)) return;
    if (ts.isIdentifier(n)) {
      const p = n.parent;
      if (ts.isVariableDeclaration(p) && p.name === n) return;
      if (ts.isParameter(p) && p.name === n) return;
      if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isMethodDeclaration(p)) && p.name === n) return;
      if (ts.isPropertyAssignment(p) && p.name === n) return;
      if (ts.isBindingElement(p) && p.propertyName === n) return;
      if (!isDeclared(n.text) && !KNOWN_BROWSER_GLOBALS.has(n.text)) free.add(n.text);
      return;
    }
    ts.forEachChild(n, visit);
  }
  const top = new Set();
  collectBodyDecls(sf.statements, top);
  scopeStack.push(top);
  ts.forEachChild(sf, visit);
  scopeStack.pop();
  return { free, assignedFree };
}

function rewriteMutableBindingsInSource(source, mutableSet) {
  const ts = require("typescript");
  if (!mutableSet || mutableSet.size === 0) return source;
  const prefix = "(function(){\n";
  const wrapped = prefix + source + "\n})();";
  const offset = prefix.length;
  const sf = ts.createSourceFile("rewrite.js", wrapped, ts.ScriptTarget.Latest, true);
  const replacements = [];
  const scopeStack = [];
  function addPat(pat, set) {
    if (!pat) return;
    if (ts.isIdentifier(pat)) set.add(pat.text);
    else if (ts.isObjectBindingPattern(pat) || ts.isArrayBindingPattern(pat)) {
      for (const el of pat.elements) addPat(el.name || el, set);
    } else if (ts.isBindingElement(pat)) addPat(pat.name, set);
  }
  function collectBodyDecls(nodes, set) {
    function walk(n) {
      if (ts.isFunctionDeclaration(n) && n.name) { set.add(n.name.text); return; }
      if (ts.isClassDeclaration(n) && n.name) { set.add(n.name.text); return; }
      if (ts.isVariableDeclaration(n)) addPat(n.name, set);
      if (ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isFunctionDeclaration(n)) return;
      ts.forEachChild(n, walk);
    }
    if (Array.isArray(nodes)) nodes.forEach(walk); else walk(nodes);
  }
  function isDeclared(name) {
    for (let i = scopeStack.length - 1; i >= 0; i--) if (scopeStack[i].has(name)) return true;
    return false;
  }
  function visit(n) {
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      const s = new Set();
      if (n.name && ts.isIdentifier(n.name) && ts.isFunctionExpression(n)) s.add(n.name.text);
      for (const p of n.parameters) addPat(p.name, s);
      if (n.body && ts.isBlock(n.body)) collectBodyDecls(n.body.statements, s);
      scopeStack.push(s);
      if (n.body) visit(n.body);
      scopeStack.pop();
      return;
    }
    if (ts.isBlock(n)) {
      const s = new Set();
      for (const st of n.statements) {
        if (ts.isVariableStatement(st) && (st.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) {
          for (const d of st.declarationList.declarations) addPat(d.name, s);
        }
      }
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) {
      const s = new Set();
      if (n.initializer && ts.isVariableDeclarationList(n.initializer)) {
        for (const d of n.initializer.declarations) addPat(d.name, s);
      }
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isCatchClause(n)) {
      const s = new Set();
      if (n.variableDeclaration) addPat(n.variableDeclaration.name, s);
      scopeStack.push(s);
      ts.forEachChild(n, visit);
      scopeStack.pop();
      return;
    }
    if (ts.isPropertyAccessExpression(n)) { visit(n.expression); return; }
    if (ts.isPropertyAssignment(n)) {
      if (ts.isComputedPropertyName(n.name)) visit(n.name.expression);
      visit(n.initializer);
      return;
    }
    if (ts.isShorthandPropertyAssignment(n)) {
      const sym = n.name.text;
      if (mutableSet.has(sym) && !isDeclared(sym)) {
        replacements.push({ start: n.getStart(sf) - offset, end: n.getEnd() - offset, text: `${sym}: __core.${sym}` });
      }
      return;
    }
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n) || ts.isLabeledStatement(n)) return;
    if (ts.isIdentifier(n)) {
      const sym = n.text;
      if (!mutableSet.has(sym) || isDeclared(sym)) return;
      const p = n.parent;
      if (ts.isVariableDeclaration(p) && p.name === n) return;
      if (ts.isParameter(p) && p.name === n) return;
      if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isMethodDeclaration(p)) && p.name === n) return;
      if (ts.isPropertyAssignment(p) && p.name === n) return;
      if (ts.isBindingElement(p) && p.propertyName === n) return;
      replacements.push({ start: n.getStart(sf) - offset, end: n.getEnd() - offset, text: `__core.${sym}` });
      return;
    }
    ts.forEachChild(n, visit);
  }
  const fnBody = sf.statements[0].expression.expression.expression.body;
  const top = new Set();
  collectBodyDecls(fnBody.statements, top);
  scopeStack.push(top);
  for (const st of fnBody.statements) visit(st);
  scopeStack.pop();

  replacements.sort((a, b) => b.start - a.start);
  let out = source;
  for (const r of replacements) {
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }
  return out;
}

function buildCoreBridgeSnippet(exportedCoreSymbols, mutableCoreSymbols = MUTABLE_SHARED_CORE_BINDINGS) {
  const entries = [...exportedCoreSymbols].sort().map((sym) => {
    if (mutableCoreSymbols.has(sym) || MUTABLE_SHARED_CORE_BINDINGS.has(sym)) {
      return `      get ${sym}() { return ${sym}; },\n      set ${sym}(v) { ${sym} = v; }`;
    }
    return `      get ${sym}() { return typeof ${sym} !== "undefined" ? ${sym} : undefined; }`;
  });

  return `
  // === Core Chunk Runtime Bridge & Lazy Triggers ===


  function __piCallChunkHook(name, ...args) {
    const hooks = chunkHooks || (typeof window !== "undefined" ? window.__PI_ENH_CHUNK_HOOKS__ : null);
    const fn = hooks && hooks[name];
    return typeof fn === "function" ? fn(...args) : undefined;
  }

  function __piLoadChunkSafe(name) {
    if (typeof window !== "undefined" && typeof window.__PI_ENH_LOAD_CHUNK__ === "function") {
      return window.__PI_ENH_LOAD_CHUNK__(name);
    }
    if (typeof window !== "undefined" && typeof window.__PI_ENH_LOAD_OPTIONAL__ === "function") {
      return window.__PI_ENH_LOAD_OPTIONAL__(name);
    }
    return Promise.reject(new Error("Chunk loader unavailable: " + name));
  }

  function __piCallChunkAsync(chunkName, fnName, ...args) {
    const existing = chunkHooks && chunkHooks[fnName];
    if (typeof existing === "function") {
      return Promise.resolve(existing(...args));
    }
    return __piLoadChunkSafe(chunkName).then(() => {
      const fn = chunkHooks && chunkHooks[fnName];
      if (typeof fn !== "function") throw new Error("Chunk handler missing: " + fnName);
      return fn(...args);
    });
  }

  function cleanupCoreSettingsProxy() {
    for (const unreg of coreSettingsProxyUnregs) {
      try { if (typeof unreg === "function") unreg(); } catch (_) {}
    }
    coreSettingsProxyUnregs = [];
    coreSettingsProxyRegistered = false;
  }

  function installCoreSettingsProxy() {
    if (coreSettingsProxyRegistered || isDisposed) return;
    const abi = typeof window !== "undefined" ? window.__PI_WEB_SETTINGS_NATIVE__ : undefined;
    if (!abi || typeof abi.registerRenderer !== "function") return;
    if (window.__PI_ENH_CHUNKS__ && window.__PI_ENH_CHUNKS__["settings-panel"]) return;
    coreSettingsProxyRegistered = true;

    const mountLazySection = (sectionId, host, context) => {
      let cancelled = false;
      const renderLoading = () => {
        host.innerHTML = '<div style="padding:18px;font-size:13px;color:var(--text-dim,#9ca3af);">正在按需加载设置面板...</div>';
      };
      const renderError = (err) => {
        if (cancelled) return;
        const msg = escapeHtml(String(err && err.message ? err.message : "加载设置面板失败"));
        host.innerHTML = '<div style="padding:18px;font-size:13px;color:#f87171;display:flex;flex-direction:column;gap:10px;align-items:flex-start;">' +
          '<span>' + msg + '</span>' +
          '<button type="button" class="pi-enh-btn-sm" data-pi-retry-settings="true">重试加载</button>' +
          '</div>';
        const btn = host.querySelector('[data-pi-retry-settings="true"]');
        if (btn) btn.addEventListener("click", () => { renderLoading(); trigger(); }, { once: true });
      };
      const trigger = () => {
        __piLoadChunkSafe("settings-panel").then(() => {
          if (cancelled) return;
          const fn = chunkHooks[sectionId === "enhancements" ? "renderEnhancementsPanel" : sectionId === "archived" ? "renderArchivedPanel" : "renderUsagePanel"];
          if (typeof fn === "function") {
            host.innerHTML = "";
            fn(host, context);
          }
        }).catch(renderError);
      };
      renderLoading();
      trigger();
      return () => { cancelled = true; host.innerHTML = ""; };
    };

    coreSettingsProxyUnregs = [
      abi.registerRenderer("enhancements", (host, ctx) => mountLazySection("enhancements", host, ctx)),
      abi.registerRenderer("archived", (host, ctx) => mountLazySection("archived", host, ctx)),
      abi.registerRenderer("usage", (host, ctx) => mountLazySection("usage", host, ctx)),
    ];
    const allSections = ["general", "browser-tab", "help", "notifications", "models", "skills", "agents", "plugins", "mcp", "execution-engine", "collaboration", "enhancements", "archived", "usage", "tags"];
    for (const sec of allSections) {
      const unreg = abi.registerTabAction(sec, () => {
        void __piCallChunkAsync("settings-panel", "toggleSettingsTabShortcut", sec);
      });
      if (typeof unreg === "function") coreSettingsProxyUnregs.push(unreg);
    }
  }

  if (typeof window !== "undefined") {
    if (window.__PI_WEB_SETTINGS_NATIVE__) installCoreSettingsProxy();
    else addManagedListener(window, "pi-web:settings-native-ready", () => installCoreSettingsProxy(), { once: true });

    addManagedListener(document, "click", (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest('[data-action="open-settings"], [data-settings-btn], .pi-enh-shortcut-btn, [aria-label*="设置"], [title*="设置"]')) {
        void __piLoadChunkSafe("settings-panel").catch(() => {});
      }
    }, { capture: true, passive: true });

    const triggerSecondaryChunk = () => {
      if (isDisposed || isLoginPage()) return;
      void __piLoadChunkSafe("secondary-ui").catch(() => {});
    };
    if (!isLoginPage()) {
      if (typeof window.requestIdleCallback === "function") {
        const ricId = window.requestIdleCallback(() => triggerSecondaryChunk(), { timeout: 2500 });
        activeCleanups.push(() => {
          try { if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(ricId); } catch (_) {}
        });
      } else {
        addManagedTimeout(triggerSecondaryChunk, 2200);
      }
    }

    for (const evName of ["contextmenu", "dblclick", "paste", "drop"]) {
      addManagedListener(document, evName, () => triggerSecondaryChunk(), { capture: true, passive: true, once: true });
    }
    addManagedListener(document, "mouseup", () => {
      try {
        const sel = window.getSelection?.();
        if (sel && String(sel.toString() || "").trim().length > 0) triggerSecondaryChunk();
      } catch (_) {}
    }, { capture: true, passive: true });
    addManagedListener(document, "click", (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== "function") return;
      if (t.closest('.directory-picker-panel, .markdown-body a, [data-pi-batch-select], [data-action="batch-delete"], .chat-input-container img, [data-pi-native-composer-layout] img')) {
        triggerSecondaryChunk();
      }
    }, { capture: true, passive: true });

    window.__PI_ENH_CORE_BRIDGE__ = {
      isDisposed: () => isDisposed,
      registerCleanup: (fn) => { if (typeof fn === "function") activeCleanups.push(fn); },
      registerSyncStep: (fn, scope = "full") => {
        if (typeof fn !== "function") return;
        const entry = { fn, scope };
        ALL_SYNC_STEPS.push(entry);
        const remove = () => {
          const idx = ALL_SYNC_STEPS.indexOf(entry);
          if (idx >= 0) ALL_SYNC_STEPS.splice(idx, 1);
        };
        activeCleanups.push(remove);
      },
      registerHook: (name, fn) => {
        chunkHooks[name] = fn;
      },
      cleanupCoreSettingsProxy,
      hydratePluginsMeta: (fullModules, fullPlugins) => {
        try {
          if (Array.isArray(fullModules) && Array.isArray(ENHANCEMENT_MODULES)) {
            const byId = new Map(fullModules.map(m => [m.id, m]));
            for (const m of ENHANCEMENT_MODULES) {
              const full = byId.get(m.id);
              if (full) Object.assign(m, full);
            }
          }
          if (Array.isArray(fullPlugins) && Array.isArray(ENHANCEMENT_PLUGINS)) {
            const byId = new Map(fullPlugins.map(p => [p.id, p]));
            for (const p of ENHANCEMENT_PLUGINS) {
              const full = byId.get(p.id);
              if (full) Object.assign(p, full);
            }
          }
        } catch (_) {}
      },
      core: {
${entries.join(",\n")}
      },
    };
    activeCleanups.push(() => {
      cleanupCoreSettingsProxy();
      delete window.__PI_ENH_CORE_BRIDGE__;
      delete window.__PI_ENH_CHUNK_HOOKS__;
      delete window.__PI_ENH_CHUNKS__;
    });
  }
`;
}

function transformCoreAfterStrip(rawCore) {
  const secondarySyncSteps = new Set([
    "syncModelScopeWarnings",
    "syncSessionBatchActions",
    "syncSessionSearchTagFilterBar",
    "highlightSearchResultsKeywords",
    "syncComposerMarkdownFormat",
    "syncImageDblClickPreview",
    "hideQuickActionAnalysisCards",
    "syncQuickActionButtons",
    "syncComposerImageZoom",
  ]);
  const core = rawCore.replace(
    /    \{ fn: ([A-Za-z0-9_]+), scope: "(?:full|chat-text)" \},\n/g,
    (line, fnName) => (secondarySyncSteps.has(fnName) ? "" : line)
  );

  const proxyDecls = `
  function syncQuickActionButtons(...a) { return __piCallChunkHook("syncQuickActionButtons", ...a); }
  function hideQuickActionAnalysisCards(...a) { return __piCallChunkHook("hideQuickActionAnalysisCards", ...a); }
  function hideQuickActionToolCards(...a) { return __piCallChunkHook("hideQuickActionToolCards", ...a); }
  function restoreQuickActionToolCards(...a) { return __piCallChunkHook("restoreQuickActionToolCards", ...a); }
  function removeQuickActionButtons(...a) { return __piCallChunkHook("removeQuickActionButtons", ...a); }
  function removeQuickActionDoms(...a) { return __piCallChunkHook("removeQuickActionDoms", ...a); }
  function closeQuickActionMenu(...a) { return __piCallChunkHook("closeQuickActionMenu", ...a); }
  function bindComposerInputListener(...a) { return __piCallChunkHook("bindComposerInputListener", ...a); }
  function getQuickReplySnapshot(...a) { return __piCallChunkHook("getQuickReplySnapshot", ...a) || null; }
  function parseQuickActionMessages(...a) { return __piCallChunkHook("parseQuickActionMessages", ...a) || null; }
  function parseQuickActionTurnMessages(...a) { return __piCallChunkHook("parseQuickActionTurnMessages", ...a) || null; }
  function matchConservativeQuickReplyFromText(...a) { return __piCallChunkHook("matchConservativeQuickReplyFromText", ...a) || null; }
  function refreshQuickActionSelection(...a) { return __piCallChunkAsync("secondary-ui", "refreshQuickActionSelection", ...a); }
  function currentQuickActionSelection(...a) { return __piCallChunkHook("currentQuickActionSelection", ...a) || null; }
  function getActiveQuickReply(...a) { return __piCallChunkHook("getActiveQuickReply", ...a) || null; }
  function consumeQuickReplyClick(...a) { return __piCallChunkHook("consumeQuickReplyClick", ...a); }
  function syncComposerImageZoom(...a) { return __piCallChunkHook("syncComposerImageZoom", ...a); }
  function removeComposerImageZoom(...a) { return __piCallChunkHook("removeComposerImageZoom", ...a); }
  function openComposerImageZoomModal(...a) { return __piCallChunkAsync("secondary-ui", "openComposerImageZoomModal", ...a); }
  function closeComposerImageZoomModal(...a) { return __piCallChunkHook("closeComposerImageZoomModal", ...a); }
  function isComposerAttachmentImage(...a) { return Boolean(__piCallChunkHook("isComposerAttachmentImage", ...a)); }
  function replaceComposerImageState(...a) { return __piCallChunkHook("replaceComposerImageState", ...a); }
  function appendComposerImageState(...a) { return __piCallChunkHook("appendComposerImageState", ...a); }
  function parseHistoryImageDataUrl(...a) { return __piCallChunkHook("parseHistoryImageDataUrl", ...a) || null; }
  function historyImageBase64ByteLength(...a) { return __piCallChunkHook("historyImageBase64ByteLength", ...a) || 0; }
  function readBlobAsDataUrl(...a) { return __piCallChunkAsync("secondary-ui", "readBlobAsDataUrl", ...a); }
  function checkPiAgentUpdate(...a) { return __piCallChunkAsync("secondary-ui", "checkPiAgentUpdate", ...a); }
  function getPiAgentUpdateState(...a) { return __piCallChunkHook("getPiAgentUpdateState", ...a) || null; }
  function setupExclusiveMediaPlayback(...a) { return __piCallChunkHook("setupExclusiveMediaPlayback", ...a); }
  window.__PI_ENH_CHECK_AGENT_UPDATE__ = checkPiAgentUpdate;
  function syncModelScopeWarnings(...a) { return __piCallChunkHook("syncModelScopeWarnings", ...a); }
  function clearModelScopeWarningVisibility(...a) { return __piCallChunkHook("clearModelScopeWarningVisibility", ...a); }
  function syncLocalPathLauncher(...a) { return __piCallChunkHook("syncLocalPathLauncher", ...a); }
  function removeLocalPathLauncher(...a) { return __piCallChunkHook("removeLocalPathLauncher", ...a); }
  function syncComposerMarkdownFormat(...a) { return __piCallChunkHook("syncComposerMarkdownFormat", ...a); }
  function removeComposerMarkdownFormat(...a) { return __piCallChunkHook("removeComposerMarkdownFormat", ...a); }
  function syncImageDblClickPreview(...a) { return __piCallChunkHook("syncImageDblClickPreview", ...a); }
  function removeImageDblClickPreview(...a) { return __piCallChunkHook("removeImageDblClickPreview", ...a); }
  function syncSessionBatchActions(...a) { return __piCallChunkHook("syncSessionBatchActions", ...a); }
  function setSessionBatchMode(...a) { return __piCallChunkHook("setSessionBatchMode", ...a); }
  function syncWorkspacePickerHover(...a) { return __piCallChunkHook("syncWorkspacePickerHover", ...a); }
  function syncCrossDeviceSessionSync(...a) { return __piCallChunkHook("syncCrossDeviceSessionSync", ...a); }
  function notifySessionCatalogFreshness(...a) { return __piCallChunkHook("notifySessionCatalogFreshness", ...a); }
  function broadcastSessionUpdate(...a) { return __piCallChunkHook("broadcastSessionUpdate", ...a); }
  function removeAnnotationUi(...a) { return __piCallChunkHook("removeAnnotationUi", ...a); }
  function syncAnnotationComposer(...a) { return __piCallChunkHook("syncAnnotationComposer", ...a); }
  function syncAnnotationMarkers(...a) { return __piCallChunkHook("syncAnnotationMarkers", ...a); }
  function removeAnnotationMarkers(...a) { return __piCallChunkHook("removeAnnotationMarkers", ...a); }
  function closeAnnotationEditor(...a) { return __piCallChunkHook("closeAnnotationEditor", ...a); }
  function closeAnnotationList(...a) { return __piCallChunkHook("closeAnnotationList", ...a); }
  function scheduleAnnotationReposition(...a) { return __piCallChunkHook("scheduleAnnotationReposition", ...a); }
  function openAnnotationEditor(...a) { return __piCallChunkAsync("secondary-ui", "openAnnotationEditor", ...a); }
  function consumeAnnotationSnapshot(...a) { return __piCallChunkHook("consumeAnnotationSnapshot", ...a); }
  function closeComposerAddMenu(...a) { return __piCallChunkHook("closeComposerAddMenu", ...a); }
  function positionComposerAddMenu(...a) { return __piCallChunkHook("positionComposerAddMenu", ...a); }
  function restoreComposerModesBottomStatus(...a) { return __piCallChunkHook("restoreComposerModesBottomStatus", ...a); }
  function removeComposerGoalBar(...a) { return __piCallChunkHook("removeComposerGoalBar", ...a); }
  function syncComposerGoalBar(...a) { return __piCallChunkHook("syncComposerGoalBar", ...a); }
  function syncComposerModesBottomStatus(...a) { return __piCallChunkHook("syncComposerModesBottomStatus", ...a); }
  function ensureComposerModesStatusObserver(...a) { return __piCallChunkHook("ensureComposerModesStatusObserver", ...a); }
  function formatComposerModesStatusText(...a) { return __piCallChunkHook("formatComposerModesStatusText", ...a); }
  function handleComposerGoalAction(...a) { return __piCallChunkAsync("secondary-ui", "handleComposerGoalAction", ...a); }
  function clearGoalTimer() {}
  function startCodeBlockScanGuard(...a) { return __piCallChunkHook("startCodeBlockScanGuard", ...a); }
  function stopCodeBlockScanGuard(...a) { return __piCallChunkHook("stopCodeBlockScanGuard", ...a); }
  function syncAllUsageBadges(...a) { return __piCallChunkHook("syncAllUsageBadges", ...a); }
  function syncCompactionCards(...a) { return __piCallChunkHook("syncCompactionCards", ...a); }
  function syncSessionSearchTagFilterBar(...a) { return __piCallChunkHook("syncSessionSearchTagFilterBar", ...a); }
  function highlightSearchResultsKeywords(...a) { return __piCallChunkHook("highlightSearchResultsKeywords", ...a); }
  function scheduleSearchResultsHighlight(...a) { return __piCallChunkHook("scheduleSearchResultsHighlight", ...a); }
  function checkAndAutoRecoverAccessDenied(...a) { return __piCallChunkHook("checkAndAutoRecoverAccessDenied", ...a); }
  function handleObsidianFileFetch(...a) { return __piCallChunkHook("handleObsidianFileFetch", ...a); }
  function cleanupSessionUploadedFiles(...a) { return __piCallChunkHook("cleanupSessionUploadedFiles", ...a); }
  function recordCapturedSubmissionAttachment(...a) { return __piCallChunkHook("recordCapturedSubmissionAttachment", ...a); }
  function clearQueueDetailCache(...a) { return __piCallChunkHook("clearQueueDetailCache", ...a); }
  function fetchQueuedMessageDetail(...a) { return __piCallChunkAsync("secondary-ui", "fetchQueuedMessageDetail", ...a); }
  function isSessionIngested(...a) { return Boolean(__piCallChunkHook("isSessionIngested", ...a)); }
  function ensureSessionIngestedBeforeDelete(...a) { return __piCallChunkAsync("secondary-ui", "ensureSessionIngestedBeforeDelete", ...a); }
  function handleEnhancedSessionSearch(...a) { return __piCallChunkAsync("secondary-ui", "handleEnhancedSessionSearch", ...a); }
  function openSessionTagsPopover(...a) { return __piCallChunkAsync("secondary-ui", "openSessionTagsPopover", ...a); }
  function closeSessionTagsPopover(...a) { return __piCallChunkHook("closeSessionTagsPopover", ...a); }
  function syncEnhancementPanelControls(...a) { return __piCallChunkHook("syncEnhancementPanelControls", ...a); }
  function cleanupSettingsNativeBridge(...a) { cleanupCoreSettingsProxy(); return __piCallChunkHook("cleanupSettingsNativeBridge", ...a); }
  function renderArchivedPanel(...a) { return __piCallChunkHook("renderArchivedPanel", ...a); }
  function refreshQuickActionsEditorDom(...a) { return __piCallChunkHook("refreshQuickActionsEditorDom", ...a); }
  function updateQuickActionDraft(...a) { return __piCallChunkHook("updateQuickActionDraft", ...a); }
  function syncSubagentDispatchRemoteState(...a) { return __piCallChunkAsync("settings-panel", "syncSubagentDispatchRemoteState", ...a); }
  function commitSubagentDispatchRemoteState(...a) { return __piCallChunkAsync("settings-panel", "commitSubagentDispatchRemoteState", ...a); }
  function forceHardReloadApp(...a) { return __piCallChunkAsync("settings-panel", "forceHardReloadApp", ...a); }
  function triggerManualRestartPiWebModal(...a) { return __piCallChunkAsync("settings-panel", "triggerManualRestartPiWebModal", ...a); }
  function getEffectiveComposerCwdSyncOrEmpty() { return typeof window !== "undefined" && typeof window.__PI_ENH_GET_ACTIVE_CWD__ === "function" ? window.__PI_ENH_GET_ACTIVE_CWD__() : ""; }
  function isVideoFile(...a) { return Boolean(__piCallChunkHook("isVideoFile", ...a)); }
  function isTextFile(...a) { return Boolean(__piCallChunkHook("isTextFile", ...a)); }
  function getLanguageForFilename(...a) { return __piCallChunkHook("getLanguageForFilename", ...a) || "text"; }
  function formatTextFileSnippet(...a) { return __piCallChunkHook("formatTextFileSnippet", ...a) || ""; }
  function getEffectiveComposerCwd(...a) { return __piCallChunkAsync("secondary-ui", "getEffectiveComposerCwd", ...a); }
  function removeComposerQueuePanel(...a) { return __piCallChunkHook("removeComposerQueuePanel", ...a); }
  function syncComposerQueuePanel(...a) { return __piCallChunkHook("syncComposerQueuePanel", ...a); }
  function computeSubagentSavings(...a) { return __piCallChunkHook("computeSubagentSavings", ...a); }
  function cancelComposerNativeSubmission() {}
  function cleanupSessionScrollTracking() {}
  function clearDomSessionSnapshots() {}
  function removeDraftRestoredBadge() {}
  function removePiMailEnhancements() {}
  function removeScrollBottomButton() {}
  function syncPiMailActiveState() {}
  function syncPiMailCards() {}
  function syncScrollBottomButton() {}
  function getActiveSessionCleanId() { return typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null; }
  function getChatInputArea() { return typeof document !== "undefined" ? document.querySelector("fieldset, .pi-enh-cursor-composer") : null; }
  function hideQuoteBar() { return __piCallChunkHook("removeAnnotationUi"); }
`;

  const bootAnchor = "  window.__PI_WEB_ENHANCEMENTS_LOADED__ = true;";
  const bootIdx = core.indexOf(bootAnchor);
  if (bootIdx < 0) throw new Error("Missing bootAnchor in Core");

  const { coreCode: strippedCore, fullModules, fullPlugins } = stripPluginUiStringsForCore(core);
  return { coreWithoutBridge: strippedCore, proxyDecls, fullModules, fullPlugins, bootAnchor };
}

function wrapChunkWithAstBindings(chunkName, chunkBody, extraPrefix, coreDecls, hookExports) {
  const combinedSource = `${extraPrefix || ""}\n${chunkBody}`;
  const probeRaw = `(function (root) {
  "use strict";
  const __bridge = root.__PI_ENH_CORE_BRIDGE__;
${combinedSource}
})(window);`;
  const localDecls = collectTopLevelDecls(probeRaw);
  const { free: freeRefs, assignedFree } = analyzeFreeIdentifiers(probeRaw);
  const ignoredLocals = new Set(["root", "__bridge", "__core", "isDisposed", "activeCleanups"]);
  const importedFromCore = [];
  const mutableCoreImports = new Set();
  const unresolved = [];
  for (const sym of [...freeRefs].sort()) {
    if (ignoredLocals.has(sym) || localDecls.has(sym) || KNOWN_BROWSER_GLOBALS.has(sym)) continue;
    if (coreDecls.has(sym)) {
      importedFromCore.push(sym);
      if (assignedFree.has(sym) || MUTABLE_SHARED_CORE_BINDINGS.has(sym)) {
        mutableCoreImports.add(sym);
      }
    } else {
      unresolved.push(sym);
    }
  }
  if (unresolved.length > 0) {
    throw new Error(`Unresolved identifiers in chunk ${chunkName}: ${unresolved.join(", ")}`);
  }

  const readonlyImports = importedFromCore.filter((sym) => !mutableCoreImports.has(sym));
  const rewrittenBody = rewriteMutableBindingsInSource(combinedSource, mutableCoreImports);
  const destructure = readonlyImports.length > 0 ? `  const { ${readonlyImports.join(", ")} } = __bridge.core;\n` : "";
  const coreBind = mutableCoreImports.size > 0 ? "  const __core = __bridge.core;\n" : "";
  const hookAssignments = hookExports
    .filter((fn) => localDecls.has(fn))
    .map((fn) => `  __bridge.registerHook(${JSON.stringify(fn)}, ${fn});`)
    .join("\n");

  const code = `(function (root) {
  "use strict";
  const __bridge = root.__PI_ENH_CORE_BRIDGE__;
  if (!__bridge || __bridge.isDisposed()) return;
${coreBind}${destructure}  let isDisposed = false;
  const activeCleanups = [];
  __bridge.registerCleanup(() => {
    isDisposed = true;
    while (activeCleanups.length > 0) {
      const fn = activeCleanups.pop();
      try { if (typeof fn === "function") fn(); } catch (_) {}
    }
  });
${rewrittenBody}
${hookAssignments}
  root.__PI_ENH_CHUNKS__ = root.__PI_ENH_CHUNKS__ || {};
  root.__PI_ENH_CHUNKS__[${JSON.stringify(chunkName)}] = true;
})(window);
`;
  return { code, importedFromCore, mutableCoreImports };
}


function buildChunkedRuntimeAssets(bundleBuffer, write = false) {
  const fullBundle = bundleBuffer.toString("utf8");
  const chunkBodies = { "settings-panel": [], "secondary-ui": [] };
  const stripRe = /  \/\* @pi-chunk:(settings-panel|secondary-ui):start \*\/\n([\s\S]*?)  \/\* @pi-chunk:\1:end \*\/\n?/g;
  const strippedRaw = fullBundle.replace(stripRe, (_, name, body) => {
    chunkBodies[name].push(body);
    return "";
  });

  if (chunkBodies["settings-panel"].length === 0 || chunkBodies["secondary-ui"].length === 0) {
    throw new Error("Chunk markers missing in modules: expected both settings-panel and secondary-ui blocks.");
  }

  const { coreWithoutBridge, proxyDecls, fullModules, fullPlugins, bootAnchor } = transformCoreAfterStrip(strippedRaw);
  const corePreDecls = collectTopLevelDecls(coreWithoutBridge.replace("  let hasDeferredSync = false;", "  let hasDeferredSync = false;" + "\n  var chunkHooks = (typeof window !== \"undefined\" && (window.__PI_ENH_CHUNK_HOOKS__ = window.__PI_ENH_CHUNK_HOOKS__ || {})) || {};\n  var coreSettingsProxyUnregs = [];\n  var coreSettingsProxyRegistered = false;\n  var composerSubmissionInFlight = false;\n  var activeAnnotationSaveHandler = null;\n  var composerModesAttrMap = new WeakMap();\n  var composerModesTextNodeMap = new WeakMap();\n  var queuedMessageDetailCache = new Map();\n  var queuedMessageDetailInFlight = new Map();\n  var currentQueueDetailCacheBytes = 0;\n  var queueDetailCacheGeneration = 0;\n  var queueAttachmentRevision = 0;").replace(bootAnchor, proxyDecls + "\n" + bootAnchor));
  const { modeIconCode, usageLedger, optionalLoader, reader } = getSharedPrefixParts(write);
  const esbuild = require("esbuild");
  const outputDir = path.join(__dirname, "..", "public", "pi-web-assets");
  if (write) fs.mkdirSync(outputDir, { recursive: true });

  // 1. Build settings-panel chunk (includes usage-ledger-core + full plugin/module UI metadata)
  const settingsPanelExtra = `
  __bridge.hydratePluginsMeta(${JSON.stringify(fullModules)}, ${JSON.stringify(fullPlugins)});
  __bridge.cleanupCoreSettingsProxy();
  let archivedDateCutoffValue = "";
  let archivedPanelSearchQuery = "";
  let isDateCleanPanelOpen = false;
  let isForceReloading = false;
  let lastCheckedArchivedIndex = null;
  let selectedArchivedIds = new Set();
  let usageDashboardModal = null;
  function clearSessionCaches() { try { return window.__PI_ENH_CLEAR_SESSION_CACHE__?.(); } catch (_) {} }
  function getSessionMemoryCacheLimit() { return window.__PI_ENH_GET_SESSION_CACHE_LIMIT__?.() ?? 40; }
`;
  const spBody = chunkBodies["settings-panel"].join("\n");
  const spWrapped = wrapChunkWithAstBindings("settings-panel", spBody, settingsPanelExtra, corePreDecls, [
    "toggleSettingsTabShortcut", "cleanupSettingsNativeBridge", "forceHardReloadApp", "triggerManualRestartPiWebModal",
    "renderArchivedPanel", "renderEnhancementsPanel", "renderUsagePanel",
    "refreshQuickActionsEditorDom", "updateQuickActionDraft", "syncEnhancementPanelControls",
    "syncSubagentDispatchRemoteState", "commitSubagentDispatchRemoteState",
  ]);
  const settingsPanelRaw = `${usageLedger}\n;\n${spWrapped.code}`;
  const settingsPanelMin = Buffer.from(esbuild.transformSync(settingsPanelRaw, {
    loader: "js", target: "es2020", minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, legalComments: "eof",
  }).code, "utf8");
  new vm.Script(settingsPanelMin.toString("utf8"), { filename: "enh-chunk-settings-panel.js" });
  const spHash = crypto.createHash("sha256").update(settingsPanelMin).digest();
  const spPath = `/pi-web-assets/enh-chunk-settings-panel-${spHash.toString("hex").slice(0, 16)}.js`;
  const spTarget = path.join(__dirname, "..", "public", spPath.slice(1));
  if (write) fs.writeFileSync(spTarget, settingsPanelMin);
  else if (!fs.existsSync(spTarget) || !fs.readFileSync(spTarget).equals(settingsPanelMin)) {
    throw new Error("设置分片资源漂移：" + spPath);
  }

  // 2. Build secondary-ui chunk
  const secondaryExtra = `
  let activeMenu = null;
  let activeSessionTagsPopover = null;
  let activeSessionTagsCleanup = null;
  let activeSessionTagsTriggerItem = null;
  let annotationEditor = null;
  let composerAddMenuContext = null;
  let composerAddMenuEl = null;
  let codeBlockScanObserver = null;
  let isSessionBatchMode = false;
  let selectedSessionBatchIds = new Set();
  let batchDeleteModal = null;
  let isSearchWarming = false;
  let pendingSearchWarmupTimer = null;
  let searchWarmupCompleted = false;
  let searchWarmupPromise = null;
  let recentlyRestoredArchivedSessionIds = new Set();
  let isComposingInput = false;
  let crossDeviceSyncChannel = null;
  let durationTooltip = null;
  let usageTooltip = null;
  let activeTooltipType = null;
  let activeZoomDialog = null;
  let composerQueuePanel = null;
  let quickActionSelection = null;
  let quickActionSelectionSessionId = null;
  let quickActionContextRequest = null;
  let quickActionLastContextScanAt = 0;
  let quickActionButton = null;
  let quickActionFallbackTrigger = null;
  let quickActionMenu = null;
  let activeTextareaInputListener = null;
  let activeTextareaElement = null;
  function getEffectiveQueueSessionId(sid) { return sid || getEffectiveComposerSessionId(); }
  function isComposerCompletionKey(e) { return e && (e.key === "Enter" || e.key === "Tab" || e.keyCode === 229); }
  function renderArchivedPanel(p, n) { return window.__PI_ENH_CHUNK_HOOKS__?.renderArchivedPanel?.(p, n); }
  function syncTabShortcutsInSettings() {}
  function closeUsageDashboard() {}
  const __origRegister = () => {
    for (const [fn, scope] of [
      [typeof syncModelScopeWarnings === "function" ? syncModelScopeWarnings : null, "full"],
      [typeof syncSessionBatchActions === "function" ? syncSessionBatchActions : null, "full"],
      [typeof syncSessionSearchTagFilterBar === "function" ? syncSessionSearchTagFilterBar : null, "full"],
      [typeof highlightSearchResultsKeywords === "function" ? highlightSearchResultsKeywords : null, "full"],
      [typeof syncComposerMarkdownFormat === "function" ? syncComposerMarkdownFormat : null, "full"],
      [typeof syncImageDblClickPreview === "function" ? syncImageDblClickPreview : null, "full"],
      [typeof hideQuickActionAnalysisCards === "function" ? hideQuickActionAnalysisCards : null, "full"],
      [typeof syncQuickActionButtons === "function" ? syncQuickActionButtons : null, "full"],
      [typeof syncComposerImageZoom === "function" ? syncComposerImageZoom : null, "full"],
    ]) {
      if (fn) __bridge.registerSyncStep(fn, scope);
    }
    window.__PI_ENH_GET_QUEUE_ATTACHMENT_REVISION__ = () => queueAttachmentRevision;
    window.__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__ = () => ({
      count: queuedMessageDetailCache.size,
      bytes: currentQueueDetailCacheBytes,
      generation: queueDetailCacheGeneration,
      inFlightCount: queuedMessageDetailInFlight.size,
    });
    activeCleanups.push(() => {
      try { if (typeof clearQueueDetailCache === "function") clearQueueDetailCache(); } catch (_) {}
      try { if (typeof stopCodeBlockScanGuard === "function") stopCodeBlockScanGuard(); } catch (_) {}
      try { if (typeof removeAnnotationUi === "function") removeAnnotationUi(); } catch (_) {}
      try { if (typeof closeComposerAddMenu === "function") closeComposerAddMenu(); } catch (_) {}
      try { if (typeof closeSessionTagsPopover === "function") closeSessionTagsPopover(); } catch (_) {}
      try { if (typeof removeQuickActionButtons === "function") removeQuickActionButtons(); } catch (_) {}
      try { if (typeof removeComposerImageZoom === "function") removeComposerImageZoom(); } catch (_) {}
    });
    if (!isDisposed && typeof scheduleDomSync === "function") {
      scheduleDomSync("full");
    }
  };
`;
  const secondaryBodyWithMount = chunkBodies["secondary-ui"].join("\n") + "\n  __origRegister();\n";
  const suWrapped = wrapChunkWithAstBindings("secondary-ui", secondaryBodyWithMount, secondaryExtra, corePreDecls, [
    "syncModelScopeWarnings", "clearModelScopeWarningVisibility", "syncLocalPathLauncher", "removeLocalPathLauncher",
    "syncComposerMarkdownFormat", "removeComposerMarkdownFormat", "syncImageDblClickPreview", "removeImageDblClickPreview",
    "syncSessionBatchActions", "setSessionBatchMode", "syncWorkspacePickerHover", "syncCrossDeviceSessionSync",
    "notifySessionCatalogFreshness", "broadcastSessionUpdate", "removeAnnotationUi", "syncAnnotationComposer",
    "syncAnnotationMarkers", "removeAnnotationMarkers", "closeAnnotationEditor", "closeAnnotationList",
    "scheduleAnnotationReposition", "openAnnotationEditor", "consumeAnnotationSnapshot", "closeComposerAddMenu",
    "positionComposerAddMenu", "restoreComposerModesBottomStatus", "removeComposerGoalBar", "syncComposerGoalBar",
    "syncComposerModesBottomStatus", "ensureComposerModesStatusObserver", "formatComposerModesStatusText",
    "handleComposerGoalAction", "startCodeBlockScanGuard", "stopCodeBlockScanGuard", "syncAllUsageBadges", "syncCompactionCards",
    "computeSubagentSavings", "syncSessionSearchTagFilterBar", "highlightSearchResultsKeywords",
    "scheduleSearchResultsHighlight", "checkAndAutoRecoverAccessDenied", "handleObsidianFileFetch",
    "cleanupSessionUploadedFiles", "recordCapturedSubmissionAttachment", "clearQueueDetailCache",
    "fetchQueuedMessageDetail", "isSessionIngested", "ensureSessionIngestedBeforeDelete",
    "handleEnhancedSessionSearch", "openSessionTagsPopover", "closeSessionTagsPopover",
    "isVideoFile", "isTextFile", "getLanguageForFilename", "formatTextFileSnippet",
    "getEffectiveComposerCwd", "removeComposerQueuePanel", "syncComposerQueuePanel",
    "syncQuickActionButtons", "hideQuickActionAnalysisCards", "hideQuickActionToolCards", "restoreQuickActionToolCards", "removeQuickActionButtons", "removeQuickActionDoms", "closeQuickActionMenu", "bindComposerInputListener", "getQuickReplySnapshot", "parseQuickActionMessages", "parseQuickActionTurnMessages", "matchConservativeQuickReplyFromText", "refreshQuickActionSelection", "currentQuickActionSelection", "getActiveQuickReply", "consumeQuickReplyClick",
    "syncComposerImageZoom", "removeComposerImageZoom", "openComposerImageZoomModal", "closeComposerImageZoomModal", "isComposerAttachmentImage", "replaceComposerImageState", "appendComposerImageState", "parseHistoryImageDataUrl", "historyImageBase64ByteLength", "readBlobAsDataUrl",
    "checkPiAgentUpdate", "getPiAgentUpdateState", "setupExclusiveMediaPlayback",
  ]);
  const secondaryUiMin = Buffer.from(esbuild.transformSync(suWrapped.code, {
    loader: "js", target: "es2020", minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, legalComments: "eof",
  }).code, "utf8");
  new vm.Script(secondaryUiMin.toString("utf8"), { filename: "enh-chunk-secondary-ui.js" });
  const suHash = crypto.createHash("sha256").update(secondaryUiMin).digest();
  const suPath = `/pi-web-assets/enh-chunk-secondary-ui-${suHash.toString("hex").slice(0, 16)}.js`;
  const suTarget = path.join(__dirname, "..", "public", suPath.slice(1));
  if (write) fs.writeFileSync(suTarget, secondaryUiMin);
  else if (!fs.existsSync(suTarget) || !fs.readFileSync(suTarget).equals(secondaryUiMin)) {
    throw new Error("次级交互分片资源漂移：" + suPath);
  }

  const chunksManifest = {
    "settings-panel": {
      path: spPath,
      sha256: spHash.toString("hex"),
      integrity: `sha256-${spHash.toString("base64")}`,
      bytes: settingsPanelMin.length,
    },
    "secondary-ui": {
      path: suPath,
      sha256: suHash.toString("hex"),
      integrity: `sha256-${suHash.toString("base64")}`,
      bytes: secondaryUiMin.length,
    },
  };

  // 3. Build lightweight Core first-screen runtime asset
  const allNeededCoreExports = new Set([...spWrapped.importedFromCore, ...suWrapped.importedFromCore]);
  const allMutableCoreExports = new Set([...spWrapped.mutableCoreImports, ...suWrapped.mutableCoreImports]);
  const bridgeSnippet = buildCoreBridgeSnippet(allNeededCoreExports, allMutableCoreExports);
  const bootIdx = coreWithoutBridge.indexOf(bootAnchor);
  const topAnchor = "  let hasDeferredSync = false;";
  const topIdx = coreWithoutBridge.indexOf(topAnchor);
  if (topIdx < 0) throw new Error("Missing topAnchor in Core");
  const coreWithTop = coreWithoutBridge.slice(0, topIdx + topAnchor.length) + "\n  var chunkHooks = (typeof window !== \"undefined\" && (window.__PI_ENH_CHUNK_HOOKS__ = window.__PI_ENH_CHUNK_HOOKS__ || {})) || {};\n  var coreSettingsProxyUnregs = [];\n  var coreSettingsProxyRegistered = false;\n  var composerSubmissionInFlight = false;\n  var activeAnnotationSaveHandler = null;\n  var composerModesAttrMap = new WeakMap();\n  var composerModesTextNodeMap = new WeakMap();\n  var queuedMessageDetailCache = new Map();\n  var queuedMessageDetailInFlight = new Map();\n  var currentQueueDetailCacheBytes = 0;\n  var queueDetailCacheGeneration = 0;\n  var queueAttachmentRevision = 0;" + coreWithoutBridge.slice(topIdx + topAnchor.length);
  const bootIdx2 = coreWithTop.indexOf(bootAnchor);
  const coreCode = coreWithTop.slice(0, bootIdx2) + proxyDecls + "\n" + bridgeSnippet + "\n" + coreWithTop.slice(bootIdx2);
  const coreFullRaw = `${modeIconCode}\n;\nwindow.__PI_ENH_CHUNK_MANIFEST__ = ${JSON.stringify(chunksManifest)};\n;\n${optionalLoader}\n;\n${reader}\n;\n${coreCode}`;
  const coreTransformed = esbuild.transformSync(coreFullRaw, {
    loader: "js", target: "es2020", minifyWhitespace: true, minifySyntax: true,
    minifyIdentifiers: true, legalComments: "eof",
  });
  const coreBytes = Buffer.from(coreTransformed.code, "utf8");
  validateSyntaxGate(coreFullRaw, "enhancements-runtime-unminified.js");
  new vm.Script(coreTransformed.code, { filename: "enhancements-runtime.js" });
  for (const pubTok of ["__PI_ENH_KERNEL_HEALTH__", "__PI_ENH_IS_PLUGIN_ENABLED__", "__PI_WEB_ENHANCEMENTS_LOADED__"]) {
    if (!coreTransformed.code.includes(pubTok)) throw new Error(`Missing required public kernel token in bundle: ${pubTok}`);
  }
  const coreHash = crypto.createHash("sha256").update(coreBytes).digest();
  const coreAssetPath = `/pi-web-assets/enhancements-${coreHash.toString("hex").slice(0, 16)}.js`;
  const coreTarget = path.join(__dirname, "..", "public", coreAssetPath.slice(1));
  if (write) fs.writeFileSync(coreTarget, coreBytes);
  else if (!fs.existsSync(coreTarget) || !fs.readFileSync(coreTarget).equals(coreBytes)) {
    throw new Error("首屏增强资源漂移：" + coreAssetPath);
  }

  return {
    runtimeAsset: {
      path: coreAssetPath,
      sha256: coreHash.toString("hex"),
      integrity: `sha256-${coreHash.toString("base64")}`,
      bytes: coreBytes.length,
    },
    chunks: chunksManifest,
  };
}

function syncMirrorBundle(bundleBuffer) {
  fs.mkdirSync(path.dirname(MIRROR_BUNDLE_PATH), { recursive: true });
  fs.writeFileSync(MIRROR_BUNDLE_PATH, buildPublicBundle(bundleBuffer, true));
}

// Keep only this release's immutable assets; old hashes contain retired code.
// This runs in the build checkout, never against an installed running service.
function pruneRetiredAssets(runtimeAsset, chunksManifest = {}) {
  const { manifest } = require("./build-optional-assets.cjs").buildOptionalAssets(__dirname);
  const current = new Set([
    runtimeAsset.path,
    ...Object.values(manifest).map(asset => asset.path),
    ...Object.values(chunksManifest || {}).map(asset => asset.path),
  ]);
  const dir = path.join(__dirname, "..", "public", "pi-web-assets");
  for (const name of fs.readdirSync(dir)) {
    if (/^(enhancements|enh-chunk-settings-panel|enh-chunk-secondary-ui|image-editor|usage-panel|xlsx-engine)-[a-f0-9]{16}\.js$/.test(name)
        && !current.has(`/pi-web-assets/${name}`)) fs.unlinkSync(path.join(dir, name));
  }
}

function resolveModuleBoundaries(lineChunks) {
  const totalLines = lineChunks.length;
  const startLines = new Array(MODULE_SPECS.length).fill(1);

  for (let i = 1; i < MODULE_SPECS.length; i++) {
    const spec = MODULE_SPECS[i];
    const matches = [];
    for (let lineIdx = 0; lineIdx < totalLines; lineIdx++) {
      if (lineChunks[lineIdx].includes(spec.startAnchor)) {
        matches.push(lineIdx + 1);
      }
    }
    if (matches.length !== 1) {
      throw new Error(
        `Anchor for module ${spec.name} ("${spec.startAnchor}") matched ${matches.length} times (expected 1).`
      );
    }
    let startLine = matches[0];
    if (
      spec.includePrecedingBanner &&
      startLine > 1 &&
      lineChunks[startLine - 2].trim() === "// =========================================="
    ) {
      startLine -= 1;
    }
    startLines[i] = startLine;
  }

  const boundaries = [];
  for (let i = 0; i < MODULE_SPECS.length; i++) {
    const startLine = startLines[i];
    const endLine = i + 1 < MODULE_SPECS.length ? startLines[i + 1] - 1 : totalLines;
    if (startLine > endLine) {
      throw new Error(`Invalid boundary for ${MODULE_SPECS[i].name}: ${startLine}..${endLine}`);
    }
    boundaries.push({
      ...MODULE_SPECS[i],
      startLine,
      endLine,
    });
  }
  return boundaries;
}

function runSplit() {
  if (!fs.existsSync(PRIMARY_BUNDLE_PATH)) {
    throw new Error(`Source bundle not found: ${PRIMARY_BUNDLE_PATH}`);
  }
  const rawBuffer = fs.readFileSync(PRIMARY_BUNDLE_PATH);
  const rawText = rawBuffer.toString("utf8");

  validateSyntaxGate(rawText, PRIMARY_BUNDLE_PATH);

  const lineChunks = splitIntoLineChunks(rawText);
  const boundaries = resolveModuleBoundaries(lineChunks);

  fs.mkdirSync(MODULES_DIR, { recursive: true });

  const manifestModules = [];
  for (const b of boundaries) {
    const moduleText = lineChunks.slice(b.startLine - 1, b.endLine).join("");
    const moduleBuffer = Buffer.from(moduleText, "utf8");
    const modulePath = path.join(MODULES_DIR, b.file);
    fs.writeFileSync(modulePath, moduleBuffer);

    const lineCount = b.endLine - b.startLine + 1;
    manifestModules.push({
      index: b.index,
      id: b.id,
      name: b.name,
      file: b.file,
      startLine: b.startLine,
      endLine: b.endLine,
      lineCount,
      lineRange: [b.startLine, b.endLine],
      lineRangeText: `${b.startLine}-${b.endLine}`,
      bytes: moduleBuffer.length,
      sha256: sha256Hex(moduleBuffer),
      responsibility: b.responsibility,
    });
  }

  syncMirrorBundle(rawBuffer);
  const { runtimeAsset, chunks } = buildChunkedRuntimeAssets(rawBuffer, true);
  const manifest = {
    schemaVersion: 1,
    edition: `koxir-standalone-${PACKAGE_VERSION}`,
    version: PACKAGE_VERSION,
    targetFile: "enhancements/pi-web-enhancements.js",
    mirrorFile: "public/pi-web-enhancements.js",
    totalLines: lineChunks.length,
    totalBytes: rawBuffer.length,
    bundleSha256: sha256Hex(rawBuffer),
    publicSha256: sha256Hex(fs.readFileSync(MIRROR_BUNDLE_PATH)),
    runtimeAsset,
    chunks,
    modules: manifestModules,
  };

  pruneRetiredAssets(manifest.runtimeAsset, manifest.chunks);
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log(
    `[build-pi-web-enhancements] Split complete: ${manifestModules.length} modules (${manifest.totalLines} lines, ${manifest.totalBytes} bytes, sha256=${manifest.bundleSha256.slice(0, 12)}...).`
  );
}

function runBuild() {
  validateOwnershipGate();
  const moduleBuffers = [];
  const manifestModules = [];
  let currentLine = 1;

  for (const spec of MODULE_SPECS) {
    const modulePath = path.join(MODULES_DIR, spec.file);
    if (!fs.existsSync(modulePath)) {
      throw new Error(`Module file missing: ${modulePath}`);
    }
    const buf = fs.readFileSync(modulePath);
    const text = buf.toString("utf8");
    const chunks = splitIntoLineChunks(text);
    const startLine = currentLine;
    const endLine = startLine + chunks.length - 1;
    currentLine = endLine + 1;

    moduleBuffers.push(buf);
    manifestModules.push({
      index: spec.index,
      id: spec.id,
      name: spec.name,
      file: spec.file,
      startLine,
      endLine,
      lineCount: chunks.length,
      lineRange: [startLine, endLine],
      lineRangeText: `${startLine}-${endLine}`,
      bytes: buf.length,
      sha256: sha256Hex(buf),
      responsibility: spec.responsibility,
    });
  }

  const combinedBuffer = Buffer.concat(moduleBuffers);
  const combinedText = combinedBuffer.toString("utf8");

  validateSyntaxGate(combinedText, PRIMARY_BUNDLE_PATH);

  fs.writeFileSync(PRIMARY_BUNDLE_PATH, combinedBuffer);
  syncMirrorBundle(combinedBuffer);
  const { runtimeAsset, chunks } = buildChunkedRuntimeAssets(combinedBuffer, true);

  const manifest = {
    schemaVersion: 1,
    edition: `koxir-standalone-${PACKAGE_VERSION}`,
    version: PACKAGE_VERSION,
    targetFile: "enhancements/pi-web-enhancements.js",
    mirrorFile: "public/pi-web-enhancements.js",
    totalLines: currentLine - 1,
    totalBytes: combinedBuffer.length,
    bundleSha256: sha256Hex(combinedBuffer),
    publicSha256: sha256Hex(fs.readFileSync(MIRROR_BUNDLE_PATH)),
    runtimeAsset,
    chunks,
    modules: manifestModules,
  };
  pruneRetiredAssets(manifest.runtimeAsset, manifest.chunks);
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log(
    `[build-pi-web-enhancements] Build complete: ${manifest.totalLines} lines, ${manifest.totalBytes} bytes, core=${manifest.runtimeAsset.bytes} bytes, vm.Script syntax gate passed.`
  );
}

function runVerify() {
  validateOwnershipGate();
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Manifest not found: ${MANIFEST_PATH}`);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  if (!Array.isArray(manifest.modules) || manifest.modules.length !== MODULE_SPECS.length) {
    throw new Error(
      `Manifest module count mismatch: expected ${MODULE_SPECS.length}, got ${manifest.modules?.length}`
    );
  }

  const moduleBuffers = [];
  let expectedStartLine = 1;

  for (let i = 0; i < MODULE_SPECS.length; i++) {
    const spec = MODULE_SPECS[i];
    const entry = manifest.modules[i];
    if (!entry || entry.file !== spec.file) {
      throw new Error(`Manifest entry #${i + 1} mismatch: expected ${spec.file}, got ${entry?.file}`);
    }
    const modulePath = path.join(MODULES_DIR, spec.file);
    if (!fs.existsSync(modulePath)) {
      throw new Error(`Module file missing: ${modulePath}`);
    }
    const buf = fs.readFileSync(modulePath);
    const actualSha = sha256Hex(buf);
    if (actualSha !== entry.sha256) {
      throw new Error(`SHA256 mismatch for ${spec.file}: manifest=${entry.sha256}, actual=${actualSha}`);
    }
    const chunks = splitIntoLineChunks(buf.toString("utf8"));
    const expectedEndLine = expectedStartLine + chunks.length - 1;
    if (entry.startLine !== expectedStartLine || entry.endLine !== expectedEndLine) {
      throw new Error(
        `Line range mismatch for ${spec.file}: manifest=${entry.startLine}-${entry.endLine}, actual=${expectedStartLine}-${expectedEndLine}`
      );
    }
    expectedStartLine = expectedEndLine + 1;
    moduleBuffers.push(buf);
  }

  const combinedBuffer = Buffer.concat(moduleBuffers);
  const combinedText = combinedBuffer.toString("utf8");

  validateSyntaxGate(combinedText, PRIMARY_BUNDLE_PATH);

  const primaryBuffer = fs.readFileSync(PRIMARY_BUNDLE_PATH);
  if (Buffer.compare(combinedBuffer, primaryBuffer) !== 0) {
    throw new Error(
      `Combined modules do not match ${PRIMARY_BUNDLE_PATH} byte-for-byte (combined=${combinedBuffer.length}B, primary=${primaryBuffer.length}B).`
    );
  }

  if (!fs.existsSync(MIRROR_BUNDLE_PATH)) throw new Error("缺少正式增强资源镜像");
  if (fs.existsSync(MIRROR_BUNDLE_PATH)) {
    const mirrorBuffer = fs.readFileSync(MIRROR_BUNDLE_PATH);
    const expectedPublic = buildPublicBundle(combinedBuffer);
    const rawOffset = mirrorBuffer.indexOf(combinedBuffer);
    if (Buffer.compare(expectedPublic, mirrorBuffer) !== 0 || rawOffset < 0 ||
        mirrorBuffer.indexOf(combinedBuffer, rawOffset + 1) !== -1 ||
        rawOffset + combinedBuffer.length !== mirrorBuffer.length) {
      throw new Error(`Public prefix/raw closure mismatch: ${MIRROR_BUNDLE_PATH}`);
    }
    validateSyntaxGate(mirrorBuffer.toString("utf8"), MIRROR_BUNDLE_PATH);
    const builtRuntime = buildChunkedRuntimeAssets(combinedBuffer, false);
    if (manifest.version !== PACKAGE_VERSION || manifest.publicSha256 !== sha256Hex(mirrorBuffer)
        || JSON.stringify(manifest.runtimeAsset) !== JSON.stringify(builtRuntime.runtimeAsset)
        || JSON.stringify(manifest.chunks) !== JSON.stringify(builtRuntime.chunks)) {
      throw new Error("版本/正式资源来源指纹不匹配");
    }
  }

  const combinedSha = sha256Hex(combinedBuffer);
  if (manifest.bundleSha256 !== combinedSha) {
    throw new Error(`Bundle SHA256 mismatch: manifest=${manifest.bundleSha256}, actual=${combinedSha}`);
  }

  console.log(
    `[build-pi-web-enhancements] Verify OK: ${MODULE_SPECS.length} modules === ${PRIMARY_BUNDLE_PATH} & ${MIRROR_BUNDLE_PATH} (${manifest.totalLines} lines, ${combinedBuffer.length} bytes, core=${manifest.runtimeAsset.bytes} bytes, sha256=${combinedSha.slice(0, 12)}..., vm.Script syntax OK).`
  );
}

function ensureSynced() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    if (fs.existsSync(PRIMARY_BUNDLE_PATH)) {
      runSplit();
      return { action: "split" };
    }
    return { action: "none" };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    let modulesChanged = false;
    for (let i = 0; i < MODULE_SPECS.length; i++) {
      const spec = MODULE_SPECS[i];
      const entry = manifest.modules && manifest.modules[i];
      const modulePath = path.join(MODULES_DIR, spec.file);
      if (!entry || !fs.existsSync(modulePath)) {
        modulesChanged = true;
        break;
      }
      const actualSha = sha256Hex(fs.readFileSync(modulePath));
      if (actualSha !== entry.sha256) {
        modulesChanged = true;
        break;
      }
    }
    if (modulesChanged) {
      runBuild();
      return { action: "build-from-modules" };
    }
    if (fs.existsSync(PRIMARY_BUNDLE_PATH)) {
      const bundleSha = sha256Hex(fs.readFileSync(PRIMARY_BUNDLE_PATH));
      if (bundleSha !== manifest.bundleSha256) {
        runSplit();
        return { action: "split-from-bundle" };
      }
    }
    return { action: "noop" };
  } catch (e) {
    console.warn("[build-pi-web-enhancements] ensureSynced warning:", e.message);
    return { action: "error", error: e.message };
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--deploy")) throw new Error("This isolated candidate builder never deploys.");
  if (args.has("--auto") || args.has("--sync")) {
    ensureSynced();
    if (args.has("--verify")) runVerify();
    return;
  }
  if (args.has("--split")) {
    runSplit();
    if (args.has("--verify")) {
      runVerify();
    }
    return;
  }
  if (args.has("--verify") && !args.has("--build") && !args.has("--deploy")) {
    runVerify();
    return;
  }
  runBuild();
  if (args.has("--verify")) {
    runVerify();
  }
}

module.exports = {
  validateOptionalLoaderOwnership,
  runBuild,
  runSplit,
  runVerify,
  ensureSynced,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error("[build-pi-web-enhancements] ERROR:", err && err.stack ? err.stack : err);
    process.exit(1);
  }
}

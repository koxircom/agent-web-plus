"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  extractEnhancementMetadata,
  buildNativePluginSettingsModuleCode,
} = require("./pi-web-settings-prepaint.cjs");
const { buildOptionalAssets } = require("./build-optional-assets.cjs");

const ENHANCEMENTS_DIR = __dirname;
const ROOT_DIR = path.resolve(ENHANCEMENTS_DIR, "..");
const MODULES_DIR = path.join(ENHANCEMENTS_DIR, "modules");
const MANIFEST_PATH = path.join(MODULES_DIR, "manifest.json");
const PRIMARY_STUB_PATH = path.join(ENHANCEMENTS_DIR, "pi-web-enhancements.js");
const PUBLIC_STUB_PATH = path.join(ROOT_DIR, "public", "pi-web-enhancements.js");
const PUBLIC_ASSETS_DIR = path.join(ROOT_DIR, "public", "pi-web-assets");
const GENERATED_SETTINGS_PATH = path.join(ROOT_DIR, "lib", "enhancement-settings.generated.ts");
const GENERATED_OPTIONAL_PATH = path.join(ROOT_DIR, "lib", "optional-assets.generated.ts");
const CATALOG_PATH = path.join(ROOT_DIR, "lib", "native-plugin-registry-catalog.json");

const RETIRED_STUB = [
  "// Retired in v1.22.0: legacy IIFE bundle replaced by native TypeScript runtime (lib/enhancements-runtime/).",
  "// Optional asset loader & prepaint helpers remain managed by enhancements/build-pi-web-enhancements.cjs.",
  "",
].join("\n");

const MODULE_SPECS = [
  {
    "index": 1,
    "id": "01-bootstrap-and-core-state",
    "file": "01-bootstrap-and-core-state.js",
    "responsibility": "IIFE 启动引导、路由自愈保护、页面标题脱敏防抖与 Managed Lifecycle（已迁移至 lib/enhancements-runtime/core-lifecycle.ts）。"
  },
  {
    "index": 2,
    "id": "02-plugin-registry-and-settings-schema",
    "file": "02-plugin-registry-and-settings-schema.js",
    "responsibility": "76 个增强插件注册表、默认配置与用户消息/装饰对齐（已迁移至 lib/enhancements-runtime/registry-and-sidebar.ts）。"
  },
  {
    "index": 3,
    "id": "03-session-cache-and-sync-engine",
    "file": "03-session-cache-and-sync-engine.js",
    "responsibility": "会话内存秒开缓存、IDB 持久化、历史顺序守卫与跨端同步（已迁移至 lib/enhancements-runtime/session-and-cache.ts）。"
  },
  {
    "index": 4,
    "id": "04-sidebar-and-session-management",
    "file": "04-sidebar-and-session-management.js",
    "responsibility": "侧边栏右键菜单、未读水位线、快捷引用工具条与跨项目状态（已迁移至 lib/enhancements-runtime/registry-and-sidebar.ts）。"
  },
  {
    "index": 5,
    "id": "05-composer-and-input-workflow",
    "file": "05-composer-and-input-workflow.js",
    "responsibility": "输入法工作流、斜杠/模型菜单协调与图片拖拽附件（已迁移至 lib/enhancements-runtime/composer-and-chat.ts）。"
  },
  {
    "index": 6,
    "id": "06-chat-view-and-tool-cards",
    "file": "06-chat-view-and-tool-cards.js",
    "responsibility": "回合耗时气泡、工具卡片折叠、Minimap 与阅读位置恢复（已迁移至 lib/enhancements-runtime/composer-and-chat.ts）。"
  },
  {
    "index": 7,
    "id": "07-kernel-scheduler-and-observers",
    "file": "07-kernel-scheduler-and-observers.js",
    "responsibility": "DOM 同步调度器、MutationObserver 与运行秒表计时器（已迁移至 lib/enhancements-runtime/composer-and-chat.ts）。"
  },
  {
    "index": 8,
    "id": "08-settings-panels-and-lifecycle",
    "file": "08-settings-panels-and-lifecycle.js",
    "responsibility": "设置弹窗扩展、用量看板桥接与统一清理钩子（已迁移至 lib/enhancements-runtime/settings-bridge.ts）。"
  }
];

function sha256Hex(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function stripJsComments(source) {
  return String(source || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/[^\n]*/g, "")
    .trim();
}

function validateOptionalLoaderOwnership(code) {
  const source = String(code || "");
  if (source.includes("__PI_OPTIONAL_ASSET_MANIFEST_PLACEHOLDER__")) {
    return;
  }
  const hasGlobalSetter =
    /(?:window|globalThis|self|root)\s*\.\s*__PI_ENH_LOAD_OPTIONAL__\s*=/.test(source) ||
    /(?:^|[^\w$.])__PI_ENH_LOAD_OPTIONAL__\s*=\s*(?:function|\([^)]*\)\s*=>|async\s*\()/.test(source);
  if (hasGlobalSetter) {
    throw new Error(
      "可选组件加载器 __PI_ENH_LOAD_OPTIONAL__ 只能由 lib/enhancements-runtime/optional-assets.ts 或 lazy-assets.js 定义"
    );
  }
}

function buildComposerModeIconsSvg() {
  const icons = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "lib", "composer-mode-icons.json"), "utf8")
  );
  const lines = ['<svg xmlns="http://www.w3.org/2000/svg">'];
  for (const [id, markup] of Object.entries(icons)) {
    const inner = Array.isArray(markup)
      ? `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${markup.map((d) => `<path d="${d}" />`).join("")}</g>`
      : String(markup);
    lines.push(`  <symbol id="${id}" viewBox="0 0 24 24">${inner}</symbol>`);
  }
  lines.push("</svg>", "");
  return lines.join("\n");
}

function syncFile(targetPath, expectedContent, write) {
  const exists = fs.existsSync(targetPath);
  const current = exists ? fs.readFileSync(targetPath, "utf8") : null;
  if (current === expectedContent) return false;
  if (!write) {
    throw new Error(`产物已漂移，请重新运行 --build：${path.relative(ROOT_DIR, targetPath)}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, expectedContent, "utf8");
  return true;
}

function buildOptionalAssetsGeneratedTs(optionalManifest) {
  return [
    "/* eslint-disable @typescript-eslint/consistent-type-imports */",
    "/**",
    " * @file optional-assets.generated.ts",
    " * Automatically generated by enhancements/build-pi-web-enhancements.cjs.",
    " * Do not edit manually.",
    " */",
    "",
    "export interface OptionalAssetEntry {",
    "  path: string;",
    "  integrity: string;",
    "  sha256?: string;",
    "  bytes?: number;",
    "}",
    "",
    `export const OPTIONAL_ASSETS_MANIFEST: Record<string, OptionalAssetEntry> = ${JSON.stringify(optionalManifest, null, 2)};`,
    "",
  ].join("\n");
}

function inspectRetiredModules() {
  const manifestModules = [];
  let cursor = 1;
  let totalBytes = 0;

  for (const spec of MODULE_SPECS) {
    const filePath = path.join(MODULES_DIR, spec.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`缺少退役占位模块：${filePath}`);
    }
    const content = fs.readFileSync(filePath, "utf8");
    const nonComment = stripJsComments(content);
    if (nonComment.length > 0) {
      throw new Error(`退役模块 ${spec.file} 不允许保留可执行代码：${nonComment.slice(0, 80)}`);
    }
    const lines = content.split(/\r?\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    const lineCount = lines.length;
    if (lineCount > 1) {
      throw new Error(`退役模块 ${spec.file} 行数超出 1 行限制（实际 ${lineCount} 行）`);
    }
    const bytes = Buffer.byteLength(content, "utf8");
    totalBytes += bytes;
    manifestModules.push({
      index: spec.index,
      id: spec.id,
      name: spec.file,
      file: spec.file,
      startLine: cursor,
      endLine: cursor + lineCount - 1,
      lineCount,
      lineRange: [cursor, cursor + lineCount - 1],
      lineRangeText: `${cursor}-${cursor + lineCount - 1}`,
      bytes,
      sha256: sha256Hex(content),
      responsibility: spec.responsibility,
    });
    cursor += lineCount;
  }

  return {
    modules: manifestModules,
    totalLines: cursor - 1,
    totalBytes,
  };
}

function prunePublicAssets(optionalManifest, write) {
  if (!fs.existsSync(PUBLIC_ASSETS_DIR)) return [];
  const keepNames = new Set(
    Object.values(optionalManifest).map((entry) => path.basename(entry.path))
  );
  const stale = [];
  for (const name of fs.readdirSync(PUBLIC_ASSETS_DIR)) {
    const isLegacyCoreOrChunk = /^(enhancements|enh-chunk-settings-panel|enh-chunk-secondary-ui)-[a-f0-9]{16}\.js$/.test(name);
    const isManagedOptional = /^(image-editor|usage-panel|xlsx-engine)-[a-f0-9]{16}\.js$/.test(name);
    if (isLegacyCoreOrChunk || (isManagedOptional && !keepNames.has(name))) {
      stale.push(name);
      if (write) {
        fs.unlinkSync(path.join(PUBLIC_ASSETS_DIR, name));
      }
    }
  }
  if (!write && stale.length > 0) {
    throw new Error(`检测到未清理的旧版增强静态资源：${stale.join(", ")}`);
  }
  return stale;
}

function run({ write = false, verify = false } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const modeWrite = Boolean(write);

  // 1. Sync / verify icon sprite
  syncFile(
    path.join(ROOT_DIR, "public", "icons", "composer-mode-icons.svg"),
    buildComposerModeIconsSvg(),
    modeWrite
  );

  // 2. Sync / verify usage-ledger-core.js
  const usageLedgerSrc = fs.readFileSync(path.join(ENHANCEMENTS_DIR, "usage-ledger-core.js"), "utf8");
  syncFile(path.join(ROOT_DIR, "bin", "usage-guard", "usage-ledger-core.js"), usageLedgerSrc, modeWrite);

  // 3. Sync / verify lib/enhancement-settings.generated.ts
  const meta = extractEnhancementMetadata(CATALOG_PATH);
  const generatedSettingsCode = buildNativePluginSettingsModuleCode(meta);
  syncFile(GENERATED_SETTINGS_PATH, generatedSettingsCode, modeWrite);

  // 4. Build / verify optional assets + lib/optional-assets.generated.ts
  const { manifest: optionalManifest } = buildOptionalAssets(ENHANCEMENTS_DIR, { write: modeWrite });
  syncFile(GENERATED_OPTIONAL_PATH, buildOptionalAssetsGeneratedTs(optionalManifest), modeWrite);

  // 5. Inspect retired module stubs (01..08)
  const { modules: manifestModules, totalLines, totalBytes } = inspectRetiredModules();

  // 6. Prune / verify legacy enhancements-*.js & enh-chunk-*.js files are absent
  prunePublicAssets(optionalManifest, modeWrite);

  // 7. Sync / verify harmless retired stubs & manifest.json
  validateOptionalLoaderOwnership(RETIRED_STUB);
  syncFile(PRIMARY_STUB_PATH, RETIRED_STUB, modeWrite);
  syncFile(PUBLIC_STUB_PATH, RETIRED_STUB, modeWrite);

  const stubSha = sha256Hex(RETIRED_STUB);
  const manifest = {
    schemaVersion: 1,
    edition: `koxir-standalone-${pkg.version}`,
    version: pkg.version,
    retired: true,
    runtimeMode: "native-ts",
    targetFile: "enhancements/pi-web-enhancements.js",
    mirrorFile: "public/pi-web-enhancements.js",
    totalLines,
    totalBytes,
    bundleSha256: stubSha,
    publicSha256: stubSha,
    runtimeAsset: null,
    chunks: {},
    optionalAssets: optionalManifest,
    modules: manifestModules,
  };
  syncFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, modeWrite);

  if (verify) {
    const readManifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    if (readManifest.retired !== true || readManifest.runtimeAsset !== null) {
      throw new Error("enhancements/modules/manifest.json 必须声明 retired=true 且 runtimeAsset=null");
    }
    if (Object.keys(readManifest.chunks || {}).length !== 0) {
      throw new Error("enhancements/modules/manifest.json chunks 必须为空对象");
    }
  }

  return manifest;
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const write = args.has("--build");
  const verify = args.has("--verify") || !write;
  try {
    const manifest = run({ write, verify });
    const label = write && verify ? "Build & Verify OK" : write ? "Build complete" : "Verify OK";
    console.log(
      `[build-pi-web-enhancements] ${label}: native-ts retired mode (${manifest.totalLines} module stub lines, optionalAssets=${Object.keys(manifest.optionalAssets).length}, runtimeAsset=null).`
    );
  } catch (err) {
    console.error("[build-pi-web-enhancements] ERROR:", err && err.stack ? err.stack : err);
    process.exit(1);
  }
}

module.exports = {
  MODULE_SPECS,
  validateOptionalLoaderOwnership,
  run,
};

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  formatRemainingLease,
  formatSessionTitle,
  formatTimestamp,
  formatTransportLabel,
} = await jiti.import("./CollaborationSettings.tsx");

const componentSource = await readFile(new URL("./CollaborationSettings.tsx", import.meta.url), "utf8");
const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
const sectionMetaSource = await readFile(new URL("./SettingsSectionMeta.tsx", import.meta.url), "utf8");
const navSource = await readFile(new URL("../lib/settings-navigation.ts", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
const globalsCssSource = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("formatSessionTitle enforces real titles and strictly masks internal session IDs", () => {
  assert.equal(formatSessionTitle("Odoo 18 进销存图片优化"), "Odoo 18 进销存图片优化");
  assert.equal(formatSessionTitle("群晖 SSD 写入排查"), "群晖 SSD 写入排查");
  assert.equal(formatSessionTitle("Fix composer focus"), "Fix composer focus");

  assert.equal(formatSessionTitle("S865"), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle("s102"), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle("12345678-1234-1234-1234-123456789abc"), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle("3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e"), "未命名会话（标题尚未生成）");

  assert.equal(formatSessionTitle(""), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle("   "), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle(null), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle(undefined), "未命名会话（标题尚未生成）");
  assert.equal(formatSessionTitle(12345), "未命名会话（标题尚未生成）");
});

test("formatTimestamp handles ISO strings and fallbacks gracefully", () => {
  assert.equal(formatTimestamp(""), "-");
  assert.equal(formatTimestamp(null), "-");
  const formatted = formatTimestamp("2026-10-25T12:00:00.000Z");
  assert.ok(formatted.includes("2026"));
});

test("formatTransportLabel and formatRemainingLease format lease metadata deterministically", () => {
  assert.equal(formatTransportLabel("http"), "HTTP 免 SSH");
  assert.equal(formatTransportLabel("shared-dir"), "共享卷免 SSH");
  assert.equal(formatTransportLabel("ssh"), "SSH 通道");
  assert.equal(formatTransportLabel("unconfigured"), "未配置");

  assert.equal(formatRemainingLease({ remainingSeconds: 125 }), "剩余 2 分 5 秒");
  assert.equal(formatRemainingLease({ remainingSeconds: 45 }), "剩余 45 秒");
  assert.equal(formatRemainingLease({ remainingSeconds: 0 }), "已过期（可清理或释放）");
  assert.equal(formatRemainingLease({ expired: true, remainingSeconds: 300 }), "已过期（可清理或释放）");
  assert.equal(
    formatRemainingLease({ expiresAt: "2026-11-30T10:15:00.000Z" }, Date.parse("2026-11-30T10:00:00.000Z")),
    "剩余 15 分 0 秒",
  );
  assert.equal(formatRemainingLease({}), "未设置租约");
});

test("collaboration settings tab is native, requires no project and lazy-loads", () => {
  assert.match(navSource, /"collaboration"/);
  assert.match(panelSource, /\{ id: "collaboration", label: (?:t\("settings\.collaboration"\)|"协作接力"), requiresProject: false \}/);
  assert.match(sectionMetaSource, /export const loadCollaborationSettings = \(\) => import\("\.\/CollaborationSettings"\)/);
  assert.match(panelSource, /const CollaborationSettings = createFastDynamicComponent\(\s*warmCollaborationSettings/);
  assert.match(panelSource, /\{sectionHost\("collaboration", <CollaborationSettings \/>\)\}/);
  assert.match(panelSource, /"execution-engine", "collaboration", (?:[^\]]*?) "enhancements"/);
  assert.match(sectionMetaSource, /if \(section === "collaboration"\) return <svg/);
});

test("collaboration settings component supports two-step safe release, forbids polling and window.confirm, and stays abortable", () => {
  // 1. 支持 GET 读取与 POST 安全解锁，严禁 setInterval/setTimeout 轮询
  assert.match(componentSource, /fetch\("\/api\/collaboration",/);
  assert.match(componentSource, /action:\s*"reap_expired"/);
  assert.match(componentSource, /action:\s*"force_release"/);
  assert.doesNotMatch(componentSource, /setInterval|setTimeout/);

  // 2. AbortController 严格处理卸载与请求竞争
  assert.match(componentSource, /new AbortController\(\)/);
  assert.match(componentSource, /abortControllerRef\.current\?\.abort\(\)/);
  assert.match(componentSource, /actionAbortRef\.current\?\.abort\(\)/);
  assert.match(componentSource, /signal: controller\.signal/);

  // 3. 严格区分 loading / error / empty / content 四种状态
  assert.match(componentSource, /role="status" aria-busy="true"/);
  assert.match(componentSource, /role="alert"/);
  assert.match(componentSource, /settings-collaboration-empty/);
  assert.match(componentSource, /settings-collaboration-list/);

  // 4. 机制提示卡片包含必要说明（合作型互斥、短租约与心跳、Worktree建议、Pi自动续做、Codex限制、传输模式）
  assert.match(componentSource, /合作型互斥/);
  assert.match(componentSource, /TTL/);
  assert.match(componentSource, /心跳/);
  assert.match(componentSource, /Git Worktree/);
  assert.match(componentSource, /Pi 自动接力/);
  assert.match(componentSource, /消耗模型 Token/);
  assert.match(componentSource, /Codex 执行端暂不支持自动唤醒/);
  assert.match(componentSource, /通用锁仅限本实例/);
  assert.match(componentSource, /Odoo 插件锁按局域网配置共享/);
  assert.match(componentSource, /HTTP 免 SSH/);
  assert.match(componentSource, /共享卷免 SSH/);
  assert.match(componentSource, /SSH 通道/);
  assert.doesNotMatch(componentSource, /跨容器与不同实例的锁不自动共享/);

  // 5. 支持清理过期锁 + 两步内联确认安全释放，严禁 window.confirm
  assert.match(componentSource, /清理过期锁/);
  assert.match(componentSource, /刷新状态/);
  assert.match(componentSource, /运行中/);
  assert.match(componentSource, /已空闲/);
  assert.match(componentSource, /释放锁/);
  assert.match(componentSource, /确认强制释放/);
  assert.match(componentSource, /取消/);
  assert.match(componentSource, /该会话仍在运行，强制释放可能导致并行冲突/);
  assert.match(componentSource, /持有会话当前未在运行，安全可释放/);
  assert.doesNotMatch(componentSource, /window\.confirm|\bconfirm\s*\(|window\.alert|window\.prompt/);
});

test("collaboration settings panel styling adheres to native variables and responsive rules", () => {
  // 1. settings.css 既有局部命名与 CSS 变量复用
  assert.match(cssSource, /\.settings-collaboration-panel \{/);
  assert.match(cssSource, /\.settings-collaboration-card \{/);
  assert.match(cssSource, /var\(--bg-panel\)/);
  assert.match(cssSource, /var\(--border\)/);
  assert.doesNotMatch(cssSource, /\.settings-collaboration[^{]*\{[^}]*display:[^}]*!important/);
  assert.match(cssSource, /overflow-wrap:\s*anywhere;/);
  assert.match(cssSource, /@media\s*\(max-width:\s*640px\)/);

  // 2. globals.css 新增 .settings-collaboration-* 局部样式校验
  assert.match(globalsCssSource, /\.settings-collaboration-lease-meta\s*\{/);
  assert.match(globalsCssSource, /\.settings-collaboration-confirm-box\s*\{/);
  assert.match(globalsCssSource, /\.settings-collaboration-owner-badge\s*\{/);
  assert.doesNotMatch(globalsCssSource, /\.settings-collaboration[^{]*\{[^}]*display:[^}]*!important/);
});

test("navigating across sections maintains clean unmounted/hidden lifecycle without DOM leaks", () => {
  assert.match(panelSource, /const sectionHost = \(id: SettingsSection, content: ReactNode\) =>/);
  assert.match(panelSource, /mountedSections\.has\(id\)/);
  assert.match(panelSource, /hidden=\{section !== id\}/);
  assert.doesNotMatch(componentSource, /document\.querySelector|document\.getElementById|replaceChildren/);
});
